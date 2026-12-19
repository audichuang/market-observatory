package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

const token = "0123456789abcdef0123456789abcdef"

func call(t *testing.T, h http.Handler, auth, target string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/fetch?url="+url.QueryEscape(target), nil)
	if auth != "" {
		req.Header.Set("Authorization", auth)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestRelay(t *testing.T) {
	var seen *http.Request
	client := &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
		seen = r
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(`{"data":1}`))}, nil
	})}
	h := newHandler(token, client)
	good := "https://api.nasdaq.com/api/calendar/earnings?date=2026-12-18"

	if rec := call(t, h, "", good); rec.Code != 401 {
		t.Fatalf("no token: %d", rec.Code)
	}
	if rec := call(t, h, "Bearer wrong", good); rec.Code != 401 {
		t.Fatalf("wrong token: %d", rec.Code)
	}
	for _, bad := range []string{"https://example.com/", "http://api.nasdaq.com/x", "https://api.nasdaq.com:8443/x", "https://u@www.nasdaq.com/x", "https://api.nasdaq.com.evil.com/x"} {
		if rec := call(t, h, "Bearer "+token, bad); rec.Code != 400 {
			t.Fatalf("%s: %d", bad, rec.Code)
		}
	}
	if seen != nil {
		t.Fatal("rejected requests must not reach upstream")
	}
	rec := call(t, h, "Bearer "+token, good)
	if rec.Code != 200 || rec.Body.String() != `{"data":1}` || rec.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("forward: %d %q", rec.Code, rec.Body.String())
	}
	if seen.URL.String() != good || seen.Header.Get("Accept-Language") == "" || seen.Header.Get("sec-fetch-mode") != "cors" || seen.Header.Get("Authorization") != "" {
		t.Fatalf("upstream request: %s %v", seen.URL, seen.Header)
	}
}
