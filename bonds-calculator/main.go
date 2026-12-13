package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"flag"
	"io"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/mattn/go-sqlite3"
)

type app struct {
	db   *sql.DB
	moex *MOEX
}

func openDB(path string) (*sql.DB, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite3", path+"?_busy_timeout=5000&_journal_mode=WAL")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	_, err = db.Exec(`CREATE TABLE IF NOT EXISTS bonds (
		ticker TEXT PRIMARY KEY, snapshot TEXT NOT NULL,
		created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
	)`)
	if err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		log.Printf("JSON response: %v", err)
	}
}
func fail(w http.ResponseWriter, err error) {
	var e *apiError
	if errors.As(err, &e) {
		writeJSON(w, e.Status, map[string]string{"error": e.Message})
		return
	}
	log.Printf("request failed: %v", err)
	writeJSON(w, 500, map[string]string{"error": "Не удалось сохранить или прочитать данные. Повторите попытку."})
}
func (a *app) fetch(r *http.Request, ticker string) (Bond, error) {
	ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
	defer cancel()
	b, err := a.moex.Bond(ctx, ticker)
	var e *apiError
	if err != nil && !errors.As(err, &e) {
		log.Printf("MOEX: %v", err)
		return b, problem(502, "Мосбиржа временно недоступна или вернула неожиданные данные. Повторите попытку; сохранённый список не изменён.")
	}
	return b, err
}
func (a *app) list(w http.ResponseWriter, r *http.Request) {
	rows, err := a.db.QueryContext(r.Context(), "SELECT snapshot FROM bonds ORDER BY created_at, ticker")
	if err != nil {
		fail(w, err)
		return
	}
	defer rows.Close()
	bonds := []Bond{}
	for rows.Next() {
		var raw string
		var bond Bond
		if err := rows.Scan(&raw); err != nil {
			fail(w, err)
			return
		}
		if err := json.Unmarshal([]byte(raw), &bond); err != nil {
			fail(w, err)
			return
		}
		bonds = append(bonds, bond)
	}
	if err := rows.Err(); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, 200, bonds)
}
func (a *app) add(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Ticker string `json:"ticker"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1024)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil {
		fail(w, problem(400, "Ожидается JSON с полем ticker."))
		return
	}
	if err := decoder.Decode(&struct{}{}); err != io.EOF {
		fail(w, problem(400, "Ожидается один JSON-объект."))
		return
	}
	ticker, err := normalizeTicker(input.Ticker)
	if err != nil {
		fail(w, err)
		return
	}
	var exists int
	if err := a.db.QueryRowContext(r.Context(), "SELECT COUNT(*) FROM bonds WHERE ticker = ?", ticker).Scan(&exists); err != nil {
		fail(w, err)
		return
	}
	if exists > 0 {
		fail(w, problem(409, "Эта облигация уже есть в вашем списке."))
		return
	}
	b, err := a.fetch(r, ticker)
	if err != nil {
		fail(w, err)
		return
	}
	raw, err := json.Marshal(b)
	if err != nil {
		fail(w, err)
		return
	}
	_, err = a.db.ExecContext(r.Context(), "INSERT INTO bonds(ticker, snapshot) VALUES (?, ?)", ticker, string(raw))
	var sqliteErr sqlite3.Error
	if errors.As(err, &sqliteErr) && sqliteErr.ExtendedCode == sqlite3.ErrConstraintPrimaryKey {
		err = problem(409, "Эта облигация уже есть в вашем списке.")
	}
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, 201, b)
}
func (a *app) remove(w http.ResponseWriter, r *http.Request) {
	ticker, err := normalizeTicker(r.PathValue("ticker"))
	if err != nil {
		fail(w, err)
		return
	}
	res, err := a.db.ExecContext(r.Context(), "DELETE FROM bonds WHERE ticker = ?", ticker)
	if err != nil {
		fail(w, err)
		return
	}
	n, err := res.RowsAffected()
	if err != nil {
		fail(w, err)
		return
	}
	if n == 0 {
		fail(w, problem(404, "Облигация уже удалена."))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
func (a *app) refresh(w http.ResponseWriter, r *http.Request) {
	ticker, err := normalizeTicker(r.PathValue("ticker"))
	if err != nil {
		fail(w, err)
		return
	}
	var exists int
	if err := a.db.QueryRowContext(r.Context(), "SELECT COUNT(*) FROM bonds WHERE ticker = ?", ticker).Scan(&exists); err != nil {
		fail(w, err)
		return
	}
	if exists == 0 {
		fail(w, problem(404, "Облигация отсутствует в списке."))
		return
	}
	b, err := a.fetch(r, ticker)
	if err != nil {
		fail(w, err)
		return
	}
	raw, err := json.Marshal(b)
	if err != nil {
		fail(w, err)
		return
	}
	res, err := a.db.ExecContext(r.Context(), "UPDATE bonds SET snapshot = ? WHERE ticker = ?", string(raw), ticker)
	if err != nil {
		fail(w, err)
		return
	}
	n, err := res.RowsAffected()
	if err != nil {
		fail(w, err)
		return
	}
	if n == 0 {
		fail(w, problem(404, "Облигация уже удалена."))
		return
	}
	writeJSON(w, 200, b)
}
func (a *app) routes(dist string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/bonds", a.list)
	mux.HandleFunc("POST /api/bonds", a.add)
	mux.HandleFunc("DELETE /api/bonds/{ticker}", a.remove)
	mux.HandleFunc("POST /api/bonds/{ticker}/refresh", a.refresh)
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 404, map[string]string{"error": "Маршрут не найден."})
	})
	files := http.FileServer(http.Dir(dist))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			writeJSON(w, 405, map[string]string{"error": "Метод не поддерживается."})
			return
		}
		if r.URL.Path == "/" || r.URL.Path == "/bonds" {
			http.ServeFile(w, r, filepath.Join(dist, "index.html"))
			return
		}
		files.ServeHTTP(w, r)
	})
	// При запуске на localhost защищаем изменения от запросов сторонних страниц.
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if strings.HasPrefix(r.URL.Path, "/api/") && r.Method != http.MethodGet && r.Method != http.MethodHead {
			if r.Header.Get("Sec-Fetch-Site") == "cross-site" {
				writeJSON(w, 403, map[string]string{"error": "Сторонний запрос отклонён."})
				return
			}
			if r.Method == http.MethodPost && !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
				writeJSON(w, 415, map[string]string{"error": "Нужен Content-Type: application/json."})
				return
			}
		}
		mux.ServeHTTP(w, r)
	})
}

func main() {
	addr := flag.String("addr", "127.0.0.1:8080", "HTTP listen address")
	path := flag.String("db", "data/invest.db", "SQLite database file")
	dist := flag.String("web", "web/dist", "Built frontend directory")
	flag.Parse()
	db, err := openDB(*path)
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()
	a := &app{db: db, moex: &MOEX{BaseURL: "https://iss.moex.com/iss", Client: &http.Client{Timeout: 15 * time.Second}}}
	server := &http.Server{Addr: *addr, Handler: a.routes(*dist), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 35 * time.Second, IdleTimeout: 60 * time.Second}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdown)
	}()
	log.Printf("Инвест: http://%s/bonds", *addr)
	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}
