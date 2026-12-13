package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func call(h http.Handler, method, path, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}
func status(t *testing.T, r *httptest.ResponseRecorder, want int) {
	t.Helper()
	if r.Code != want {
		t.Fatalf("HTTP %d, want %d: %s", r.Code, want, r.Body.String())
	}
}
func TestAPIAndPersistence(t *testing.T) {
	d, m := fixture()
	client := fixtureServer(t, d, m)
	path := filepath.Join(t.TempDir(), "data", "test.db")
	db, err := openDB(path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	a := &app{db: db, moex: client}
	h := a.routes(t.TempDir())
	res := call(h, "GET", "/api/bonds", "")
	status(t, res, 200)
	if strings.TrimSpace(res.Body.String()) != "[]" {
		t.Fatal(res.Body.String())
	}
	res = call(h, "POST", "/api/bonds", `{"ticker":" test "}`)
	status(t, res, 201)
	var b Bond
	if err := json.Unmarshal(res.Body.Bytes(), &b); err != nil {
		t.Fatal(err)
	}
	near(t, b.CurrentPrice, 523.1)
	status(t, call(h, "POST", "/api/bonds", `{"ticker":"TEST"}`), 409)
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = openDB(path)
	if err != nil {
		t.Fatal(err)
	}
	a.db = db
	res = call(h, "GET", "/api/bonds", "")
	status(t, res, 200)
	var saved []Bond
	if err := json.Unmarshal(res.Body.Bytes(), &saved); err != nil || len(saved) != 1 {
		t.Fatal("lost persisted data")
	}
	m["marketdata"] = issBlock{Columns: []string{"LAST"}, Data: [][]any{{60}}}
	res = call(h, "POST", "/api/bonds/TEST/refresh", "")
	status(t, res, 200)
	if err := json.Unmarshal(res.Body.Bytes(), &b); err != nil {
		t.Fatal(err)
	}
	near(t, b.CurrentPrice, 600)
	broken := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Error(w, "outage", 503) }))
	defer broken.Close()
	a.moex = &MOEX{BaseURL: broken.URL, Client: broken.Client()}
	status(t, call(h, "POST", "/api/bonds/TEST/refresh", ""), 502)
	res = call(h, "GET", "/api/bonds", "")
	status(t, res, 200)
	if err := json.Unmarshal(res.Body.Bytes(), &saved); err != nil {
		t.Fatal(err)
	}
	near(t, saved[0].CurrentPrice, 600)
	status(t, call(h, "DELETE", "/api/bonds/TEST", ""), 204)
	status(t, call(h, "DELETE", "/api/bonds/TEST", ""), 404)
	status(t, call(h, "POST", "/api/bonds/TEST/refresh", ""), 404)
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = openDB(path)
	if err != nil {
		t.Fatal(err)
	}
	a.db = db
	res = call(h, "GET", "/api/bonds", "")
	if strings.TrimSpace(res.Body.String()) != "[]" {
		t.Fatal("deletion did not persist")
	}
}
func TestValidation(t *testing.T) {
	d, m := fixture()
	db, err := openDB(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	h := (&app{db: db, moex: fixtureServer(t, d, m)}).routes(t.TempDir())
	for _, body := range []string{`{}`, `{"ticker":""}`, `{"ticker":"../../TEST"}`, `{"ticker":123}`, `{"ticker":"TEST","extra":1}`, `{"ticker":"TEST"} {}`, `null`, `not json`, strings.Repeat("a", 1100)} {
		status(t, call(h, "POST", "/api/bonds", body), 400)
	}
	r := httptest.NewRequest("POST", "/api/bonds", strings.NewReader(`{"ticker":"TEST"}`))
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	status(t, w, 415)
	r = httptest.NewRequest("DELETE", "/api/bonds/TEST", nil)
	r.Header.Set("Sec-Fetch-Site", "cross-site")
	w = httptest.NewRecorder()
	h.ServeHTTP(w, r)
	status(t, w, 403)
	status(t, call(h, "GET", "/api/unknown", ""), 404)
}
func TestFrontendRoutes(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("<html>invest</html>"), 0600); err != nil {
		t.Fatal(err)
	}
	h := (&app{}).routes(dir)
	for _, path := range []string{"/", "/bonds"} {
		res := call(h, "GET", path, "")
		status(t, res, 200)
		if !strings.Contains(res.Body.String(), "invest") {
			t.Fatal("missing SPA")
		}
	}
}
