package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type Bond struct {
	Ticker             string     `json:"ticker"`
	Name               string     `json:"name"`
	ISIN               string     `json:"isin"`
	Currency           string     `json:"currency"`
	FaceValue          *float64   `json:"faceValue"`
	MaturityDate       string     `json:"maturityDate"`
	ListingLevel       string     `json:"listingLevel"`
	CreditRating       *string    `json:"creditRating"`
	CouponFrequency    *float64   `json:"couponFrequency"`
	CouponPeriodDays   *float64   `json:"couponPeriodDays"`
	CouponPeriodMonths *float64   `json:"couponPeriodMonths"`
	NextCoupon         string     `json:"nextCoupon"`
	CouponRate         *float64   `json:"couponRate"`
	CouponValue        *float64   `json:"couponValue"`
	PricePercent       *float64   `json:"pricePercent"`
	CurrentPrice       *float64   `json:"currentPrice"`
	AccruedInterest    *float64   `json:"accruedInterest"`
	DirtyPrice         *float64   `json:"dirtyPrice"`
	PriceSource        string     `json:"priceSource"`
	QuoteTime          string     `json:"quoteTime"`
	Board              string     `json:"board"`
	UpdatedAt          string     `json:"updatedAt"`
	CashFlows          []CashFlow `json:"cashFlows"`
	CashFlowError      string     `json:"cashFlowError,omitempty"`
}

type CashFlow struct {
	Date     string   `json:"date"`
	Kind     string   `json:"kind"`
	Amount   *float64 `json:"amount"`
	Currency string   `json:"currency"`
}

type apiError struct {
	Status  int
	Message string
}

func (e *apiError) Error() string              { return e.Message }
func problem(status int, message string) error { return &apiError{status, message} }

type issBlock struct {
	Columns []string `json:"columns"`
	Data    [][]any  `json:"data"`
}

func (b issBlock) rows() ([]map[string]any, error) {
	rows := make([]map[string]any, 0, len(b.Data))
	for _, data := range b.Data {
		if len(data) != len(b.Columns) {
			return nil, fmt.Errorf("invalid ISS row length")
		}
		row := make(map[string]any, len(data))
		for i, name := range b.Columns {
			row[name] = data[i]
		}
		rows = append(rows, row)
	}
	return rows, nil
}

type MOEX struct {
	BaseURL string
	Client  *http.Client
}

func (m *MOEX) get(ctx context.Context, path string, blocks string) (map[string]issBlock, error) {
	return m.getParams(ctx, path, blocks, url.Values{})
}

func (m *MOEX) getParams(ctx context.Context, path string, blocks string, q url.Values) (map[string]issBlock, error) {
	q.Set("iss.meta", "off")
	q.Set("iss.only", blocks)
	q.Set("lang", "ru")
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, m.BaseURL+path+"?"+q.Encode(), nil)
	if err != nil {
		return nil, err
	}
	res, err := m.Client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("MOEX request: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("MOEX HTTP %d", res.StatusCode)
	}
	var result map[string]issBlock
	if err := json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&result); err != nil {
		return nil, err
	}
	for _, block := range strings.Split(blocks, ",") {
		if value, ok := result[block]; !ok || len(value.Columns) == 0 {
			return nil, fmt.Errorf("missing ISS block %s", block)
		}
	}
	return result, nil
}

var tickerPattern = regexp.MustCompile(`^[A-Z0-9_-]{1,36}$`)
var dateInName = regexp.MustCompile(`\s*\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2}))\b`)

func normalizeTicker(s string) (string, error) {
	s = strings.ToUpper(strings.TrimSpace(s))
	if !tickerPattern.MatchString(s) {
		return "", problem(400, "Укажите корректный тикер, например SU26238RMFS4.")
	}
	return s, nil
}
func str(v any) string {
	if v == nil {
		return ""
	}
	return fmt.Sprint(v)
}
func number(v any) *float64 {
	if v == nil {
		return nil
	}
	f, err := strconv.ParseFloat(str(v), 64)
	if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
		return nil
	}
	return &f
}
func positive(v *float64) bool { return v != nil && *v > 0 }
func currency(s string) string {
	if s == "SUR" {
		return "RUB"
	}
	return s
}
func date(s string) string {
	if _, err := time.Parse("2006-01-02", s); err != nil {
		return ""
	}
	return s
}
func prefer(row, description map[string]any, key, fallback string) any {
	if row[key] != nil {
		return row[key]
	}
	return description[fallback]
}

func (m *MOEX) Bond(ctx context.Context, ticker string) (Bond, error) {
	var b Bond
	payload, err := m.get(ctx, "/securities/"+url.PathEscape(ticker)+".json", "description,boards")
	if err != nil {
		return b, err
	}
	rows, err := payload["description"].rows()
	if err != nil {
		return b, err
	}
	if len(rows) == 0 {
		return b, problem(404, "Бумага с таким тикером не найдена. Нужен точный SECID Мосбиржи.")
	}
	d := map[string]any{}
	for _, row := range rows {
		d[str(row["name"])] = row["value"]
	}
	if str(d["GROUP"]) != "stock_bonds" {
		return b, problem(422, "Этот инструмент не является облигацией.")
	}
	if !strings.HasPrefix(str(d["COUPON_DETAILS"]), "Фиксированный") || strings.Contains(strings.ToLower(str(d["COUPON_DETAILS"])), "неизвест") {
		return b, problem(422, "Для этого калькулятора нужна облигация с фиксированным известным купоном.")
	}
	boards, err := payload["boards"].rows()
	if err != nil {
		return b, err
	}
	var selected map[string]any
	for _, board := range boards {
		if str(board["engine"]) != "stock" || str(board["market"]) != "bonds" {
			continue
		}
		if selected == nil || (str(board["is_primary"]) == "1" && str(selected["is_primary"]) != "1") ||
			(str(board["is_primary"]) == str(selected["is_primary"]) && str(board["is_traded"]) == "1" && str(selected["is_traded"]) != "1") {
			selected = board
		}
	}
	s, md := map[string]any{}, map[string]any{}
	if selected != nil {
		b.Board = str(selected["boardid"])
		market, err := m.get(ctx, "/engines/stock/markets/bonds/boards/"+url.PathEscape(b.Board)+"/securities/"+url.PathEscape(ticker)+".json", "securities,marketdata")
		if err != nil {
			return b, err
		}
		ss, err := market["securities"].rows()
		if err != nil {
			return b, err
		}
		mm, err := market["marketdata"].rows()
		if err != nil {
			return b, err
		}
		if len(ss) > 0 {
			s = ss[0]
		}
		if len(mm) > 0 {
			md = mm[0]
		}
	}
	b.Ticker = ticker
	b.Name = strings.TrimSpace(dateInName.ReplaceAllString(str(d["NAME"]), ""))
	b.ISIN = str(d["ISIN"])
	b.Currency = currency(str(prefer(s, d, "FACEUNIT", "FACEUNIT")))
	b.FaceValue = number(prefer(s, d, "FACEVALUE", "FACEVALUE"))
	b.MaturityDate = date(str(prefer(s, d, "MATDATE", "MATDATE")))
	b.ListingLevel = map[string]string{"1": "Первый уровень", "2": "Второй уровень", "3": "Третий уровень"}[str(prefer(s, d, "LISTLEVEL", "LISTLEVEL"))]
	b.CouponFrequency = number(d["COUPONFREQUENCY"])
	b.CouponPeriodDays = number(s["COUPONPERIOD"])
	if positive(b.CouponFrequency) {
		months := 12 / *b.CouponFrequency
		b.CouponPeriodMonths = &months
	}
	b.NextCoupon = date(str(prefer(s, d, "NEXTCOUPON", "COUPONDATE")))
	b.CouponRate = number(prefer(s, d, "COUPONPERCENT", "COUPONPERCENT"))
	b.CouponValue = number(prefer(s, d, "COUPONVALUE", "COUPONVALUE"))
	b.AccruedInterest = number(s["ACCRUEDINT"])
	// LAST/PREVPRICE — чистая котировка в процентах от текущего номинала.
	if selected != nil && str(selected["unit"]) == "%" && currency(str(s["CURRENCYID"])) == b.Currency {
		if last := number(md["LAST"]); positive(last) {
			b.PricePercent, b.PriceSource, b.QuoteTime = last, "last", str(md["SYSTIME"])
		} else if prev := number(s["PREVPRICE"]); positive(prev) {
			b.PricePercent, b.PriceSource, b.QuoteTime = prev, "previous_close", str(s["PREVDATE"])
		}
	}
	if positive(b.FaceValue) && positive(b.PricePercent) {
		price := *b.FaceValue * *b.PricePercent / 100
		b.CurrentPrice = &price
		if b.AccruedInterest != nil {
			dirty := price + *b.AccruedInterest
			b.DirtyPrice = &dirty
		}
	}
	b.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	b.CashFlows, err = m.cashFlows(ctx, ticker)
	if err != nil {
		// Котировки и описание доступны даже при недоступности расписания.
		b.CashFlows = nil
		b.CashFlowError = "Не удалось загрузить полное расписание выплат. Обновите данные облигации."
	}
	return b, nil
}

func (m *MOEX) cashFlows(ctx context.Context, ticker string) ([]CashFlow, error) {
	flows := []CashFlow{}
	path := "/statistics/engines/stock/markets/bonds/bondization/" + url.PathEscape(ticker) + ".json"
	for _, part := range []struct{ block, dateKey, kind string }{
		{"coupons", "coupondate", "coupon"}, {"amortizations", "amortdate", "principal"},
	} {
		for start := 0; ; {
			payload, err := m.getParams(ctx, path, part.block+","+part.block+".cursor", url.Values{
				"limit": {"100"}, part.block + ".start": {strconv.Itoa(start)},
			})
			if err != nil {
				return nil, err
			}
			rows, err := payload[part.block].rows()
			if err != nil {
				return nil, err
			}
			cursor, err := payload[part.block+".cursor"].rows()
			if err != nil || len(cursor) != 1 {
				return nil, fmt.Errorf("invalid payment cursor")
			}
			total := number(cursor[0]["TOTAL"])
			if total == nil || *total < 0 || *total > 10000 || math.Trunc(*total) != *total {
				return nil, fmt.Errorf("invalid payment total")
			}
			for _, row := range rows {
				when := date(str(row[part.dateKey]))
				if when == "" {
					return nil, fmt.Errorf("invalid payment date")
				}
				flows = append(flows, CashFlow{Date: when, Kind: part.kind, Amount: number(row["value"]), Currency: currency(str(row["faceunit"]))})
			}
			start += len(rows)
			if start >= int(*total) {
				break
			}
			if len(rows) == 0 {
				return nil, fmt.Errorf("incomplete payment schedule")
			}
		}
	}
	return flows, nil
}
