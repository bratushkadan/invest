package main

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// Fixtures use ISS's column/data format and different previous/last prices.
func fixture() (map[string]any, map[string]any) {
	d := map[string]any{"SECID": "TEST", "NAME": "ОФЗ-ПД 26238 15/05/2041", "GROUP": "stock_bonds", "COUPON_DETAILS": "Фиксированный с известными купонами", "FACEVALUE": "1000", "FACEUNIT": "SUR", "MATDATE": "2041-05-15", "LISTLEVEL": "1", "COUPONFREQUENCY": "2", "COUPONVALUE": "35.4", "COUPONPERCENT": "7.1", "COUPONDATE": "2026-12-02"}
	m := map[string]any{
		"securities": issBlock{Columns: []string{"FACEVALUE", "FACEUNIT", "CURRENCYID", "PREVPRICE", "PREVDATE", "ACCRUEDINT", "COUPONPERIOD"}, Data: [][]any{{1000, "SUR", "SUR", 50, "2026-10-26", 28.59, 182}}},
		"marketdata": issBlock{Columns: []string{"LAST", "SYSTIME"}, Data: [][]any{{52.31, "2026-10-27 17:00:00"}}},
	}
	return d, m
}
func fixtureServer(t *testing.T, d map[string]any, m map[string]any) *MOEX {
	t.Helper()
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/securities/TEST.json" {
			block := issBlock{Columns: []string{"name", "value"}, Data: [][]any{}}
			for k, v := range d {
				block.Data = append(block.Data, []any{k, v})
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"description": block, "boards": issBlock{Columns: []string{"boardid", "engine", "market", "is_primary", "is_traded", "unit"}, Data: [][]any{{"REPO", "stock", "repo", 1, 1, "%"}, {"SECONDARY", "stock", "bonds", 0, 1, "%"}, {"TQOB", "stock", "bonds", 1, 1, "%"}}}})
		} else if r.URL.Path == "/engines/stock/markets/bonds/boards/TQOB/securities/TEST.json" {
			_ = json.NewEncoder(w).Encode(m)
		} else if r.URL.Path == "/statistics/engines/stock/markets/bonds/bondization/TEST.json" {
			block := strings.Split(r.URL.Query().Get("iss.only"), ",")[0]
			dateKey, value := "coupondate", 35.4
			if block == "amortizations" {
				dateKey, value = "amortdate", 1000
			}
			_ = json.NewEncoder(w).Encode(map[string]issBlock{
				block:             {Columns: []string{dateKey, "value", "faceunit"}, Data: [][]any{{"2041-05-15", value, "RUB"}}},
				block + ".cursor": {Columns: []string{"INDEX", "TOTAL", "PAGESIZE"}, Data: [][]any{{0, 1, 100}}},
			})
		} else {
			t.Errorf("unexpected route: %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(s.Close)
	return &MOEX{BaseURL: s.URL, Client: s.Client()}
}
func near(t *testing.T, v *float64, want float64) {
	t.Helper()
	if v == nil || math.Abs(*v-want) > 1e-8 {
		t.Fatalf("got %v, want %v", v, want)
	}
}
func TestBondPricingAndMetadata(t *testing.T) {
	d, m := fixture()
	b, err := fixtureServer(t, d, m).Bond(context.Background(), "TEST")
	if err != nil {
		t.Fatal(err)
	}
	if b.Name != "ОФЗ-ПД 26238" || b.Board != "TQOB" || b.Currency != "RUB" || b.ListingLevel != "Первый уровень" {
		t.Fatalf("wrong metadata: %+v", b)
	}
	near(t, b.CurrentPrice, 523.1)
	near(t, b.DirtyPrice, 551.69)
	near(t, b.CouponPeriodMonths, 6)
	near(t, b.CouponPeriodDays, 182)
	if b.PriceSource != "last" || b.CreditRating != nil {
		t.Fatalf("wrong provenance: %+v", b)
	}
	if len(b.CashFlows) != 2 || b.CashFlowError != "" {
		t.Fatalf("missing schedule: %+v", b)
	}
}
func TestPriceFallbackAndMissingData(t *testing.T) {
	for _, tc := range []struct {
		name           string
		last, previous any
		want           *float64
		source         string
	}{
		{"no last trade", nil, 50, number(500), "previous_close"}, {"zero last", 0, 50, number(500), "previous_close"}, {"no quotes", nil, nil, nil, ""}, {"zero quotes", 0, 0, nil, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d, m := fixture()
			sec := m["securities"].(issBlock)
			sec.Data[0][3] = tc.previous
			m["marketdata"] = issBlock{Columns: []string{"LAST"}, Data: [][]any{{tc.last}}}
			b, err := fixtureServer(t, d, m).Bond(context.Background(), "TEST")
			if err != nil {
				t.Fatal(err)
			}
			if tc.want == nil {
				if b.CurrentPrice != nil || b.DirtyPrice != nil {
					t.Fatal("invented a price or yield")
				}
			} else {
				near(t, b.CurrentPrice, *tc.want)
			}
			if b.PriceSource != tc.source {
				t.Fatalf("source: %s", b.PriceSource)
			}
		})
	}
}
func TestCurrencyMismatch(t *testing.T) {
	d, m := fixture()
	sec := m["securities"].(issBlock)
	sec.Data[0][2] = "USD"
	b, err := fixtureServer(t, d, m).Bond(context.Background(), "TEST")
	if err != nil {
		t.Fatal(err)
	}
	if b.CurrentPrice != nil {
		t.Fatal("cross-currency price requires an exchange rate")
	}
}
func TestRejectUnsupported(t *testing.T) {
	for _, tc := range []struct{ key, value string }{{"GROUP", "stock_shares"}, {"COUPON_DETAILS", "Ставка RUONIA"}, {"COUPON_DETAILS", "Фиксированный с неизвестными купонами"}} {
		t.Run(tc.value, func(t *testing.T) {
			d, m := fixture()
			d[tc.key] = tc.value
			_, err := fixtureServer(t, d, m).Bond(context.Background(), "TEST")
			var api *apiError
			if !errors.As(err, &api) || api.Status != 422 {
				t.Fatalf("expected 422: %v", err)
			}
		})
	}
}
func TestBadResponses(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		status     int
		want404    bool
	}{
		{"HTTP error", "outage", 503, false}, {"HTML", "<html>error</html>", 200, false}, {"missing blocks", "{}", 200, false},
		{"unknown ticker", `{"description":{"columns":["name","value"],"data":[]},"boards":{"columns":["boardid"],"data":[]}}`, 200, true},
		{"broken row", `{"description":{"columns":["name","value"],"data":[["GROUP"]]},"boards":{"columns":["boardid"],"data":[]}}`, 200, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer s.Close()
			_, err := (&MOEX{BaseURL: s.URL, Client: s.Client()}).Bond(context.Background(), "TEST")
			if err == nil {
				t.Fatal("expected error")
			}
			if tc.want404 {
				var api *apiError
				if !errors.As(err, &api) || api.Status != 404 {
					t.Fatal(err)
				}
			}
		})
	}
}
func TestNameDates(t *testing.T) {
	for _, date := range []string{"15/05/2041", "15/05/41", "15.05.2041", "2041-05-15"} {
		if got := strings.TrimSpace(dateInName.ReplaceAllString("Выпуск 26238 "+date, "")); got != "Выпуск 26238" {
			t.Fatal(got)
		}
	}
}

func TestCashFlowPagination(t *testing.T) {
	requested := []string{}
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		block := strings.Split(r.URL.Query().Get("iss.only"), ",")[0]
		start := r.URL.Query().Get(block + ".start")
		requested = append(requested, block+":"+start)
		var rows [][]any
		dateKey, total := "coupondate", 3
		if block == "amortizations" {
			dateKey, total = "amortdate", 1
			rows = [][]any{{"2041-05-15", 1000, "SUR"}}
		} else if start == "0" {
			rows = [][]any{{"2040-05-16", 35.4, "RUB"}, {"2040-11-14", 35.4, "RUB"}}
		} else if start == "2" {
			rows = [][]any{{"2041-05-15", 35.4, "RUB"}}
		} else {
			t.Errorf("unexpected offset: %s", start)
		}
		_ = json.NewEncoder(w).Encode(map[string]issBlock{
			block: {Columns: []string{dateKey, "value", "faceunit"}, Data: rows},
			// ISS may return INDEX=0 even when coupons.start is nonzero.
			block + ".cursor": {Columns: []string{"INDEX", "TOTAL", "PAGESIZE"}, Data: [][]any{{0, total, 2}}},
		})
	}))
	defer s.Close()
	flows, err := (&MOEX{BaseURL: s.URL, Client: s.Client()}).cashFlows(context.Background(), "TEST")
	if err != nil {
		t.Fatal(err)
	}
	if len(flows) != 4 || strings.Join(requested, ",") != "coupons:0,coupons:2,amortizations:0" {
		t.Fatalf("bad pagination: %v %+v", requested, flows)
	}
	if flows[3].Currency != "RUB" || flows[3].Kind != "principal" {
		t.Fatal(flows[3])
	}
}

func TestCashFlowMissingPage(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]issBlock{
			"coupons":        {Columns: []string{"coupondate", "value", "faceunit"}, Data: [][]any{}},
			"coupons.cursor": {Columns: []string{"TOTAL"}, Data: [][]any{{3}}},
		})
	}))
	defer s.Close()
	_, err := (&MOEX{BaseURL: s.URL, Client: s.Client()}).cashFlows(context.Background(), "TEST")
	if err == nil {
		t.Fatal("incomplete schedule must not be returned as complete")
	}
}
