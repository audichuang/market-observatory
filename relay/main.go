// nasdaq-relay forwards GET requests to nasdaq.com for the market-observatory Worker.
// Since 2026-12-17 Nasdaq resets connections from Cloudflare Workers (the Worker's fetch
// rewrites Connection/Accept-Encoding, which Nasdaq's bot filter requires); the same request
// from the home IP with browser headers passes. Deployed on ttnas behind the ttnas tunnel.
package main

import (
	"crypto/subtle"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

var allowedHosts = map[string]bool{"api.nasdaq.com": true, "www.nasdaq.com": true}

// Accept-Language plus the sec-* set is what Nasdaq checks; Go adds Accept-Encoding: gzip itself
// and decompresses transparently.
var browserHeaders = map[string]string{
	"User-Agent":         "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
	"Accept":             "application/json, text/plain, */*",
	"Accept-Language":    "en-US,en;q=0.9",
	"Origin":             "https://www.nasdaq.com",
	"Referer":            "https://www.nasdaq.com/",
	"sec-ch-ua":          `"Chromium";v="142", "Google Chrome";v="142", "Not_A Brand";v="99"`,
	"sec-ch-ua-mobile":   "?0",
	"sec-ch-ua-platform": `"macOS"`,
	"sec-fetch-dest":     "empty",
	"sec-fetch-mode":     "cors",
	"sec-fetch-site":     "same-site",
}

const maxBody = 8 << 20

func allowed(u *url.URL) bool {
	return u.Scheme == "https" && allowedHosts[u.Hostname()] && u.Port() == "" && u.User == nil
}

func newClient() *http.Client {
	return &http.Client{
		Timeout: 20 * time.Second,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 3 || !allowed(req.URL) {
				return errors.New("redirect outside nasdaq.com")
			}
			return nil
		},
	}
}

func newHandler(token string, client *http.Client) http.Handler {
	want := []byte("Bearer " + token)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { io.WriteString(w, "ok") })
	mux.HandleFunc("GET /fetch", func(w http.ResponseWriter, r *http.Request) {
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), want) != 1 {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		target, err := url.Parse(r.URL.Query().Get("url"))
		if err != nil || !allowed(target) {
			http.Error(w, "url must be https://api.nasdaq.com or https://www.nasdaq.com", http.StatusBadRequest)
			return
		}
		start := time.Now()
		req, _ := http.NewRequestWithContext(r.Context(), http.MethodGet, target.String(), nil)
		for k, v := range browserHeaders {
			req.Header.Set(k, v)
		}
		resp, err := client.Do(req)
		if err != nil {
			log.Printf("ERR %s%s %v", target.Host, target.Path, err)
			http.Error(w, "upstream: "+err.Error(), http.StatusBadGateway)
			return
		}
		defer resp.Body.Close()
		if ct := resp.Header.Get("Content-Type"); ct != "" {
			w.Header().Set("Content-Type", ct)
		}
		w.WriteHeader(resp.StatusCode)
		n, _ := io.Copy(w, io.LimitReader(resp.Body, maxBody))
		log.Printf("%d %s%s %dB %dms", resp.StatusCode, target.Host, target.Path, n, time.Since(start).Milliseconds())
	})
	return mux
}

func main() {
	addr := flag.String("addr", ":8794", "listen address")
	health := flag.Bool("healthcheck", false, "probe /healthz on -addr and exit (for the compose healthcheck)")
	flag.Parse()
	if *health {
		port := (*addr)[strings.LastIndex(*addr, ":"):]
		resp, err := http.Get("http://127.0.0.1" + port + "/healthz")
		if err != nil || resp.StatusCode != http.StatusOK {
			os.Exit(1)
		}
		return
	}
	raw, err := os.ReadFile(os.Getenv("RELAY_TOKEN_FILE"))
	token := strings.TrimSpace(string(raw))
	if err != nil || len(token) < 32 {
		log.Fatalf("RELAY_TOKEN_FILE must name a file holding a token of at least 32 characters")
	}
	srv := &http.Server{Addr: *addr, Handler: newHandler(token, newClient()), ReadHeaderTimeout: 10 * time.Second, WriteTimeout: 30 * time.Second}
	fmt.Println("nasdaq-relay listening on", *addr)
	log.Fatal(srv.ListenAndServe())
}
