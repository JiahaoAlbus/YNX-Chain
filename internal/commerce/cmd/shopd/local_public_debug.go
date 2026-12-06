package main

import (
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/commerce"
)

var localPublicDetail = regexp.MustCompile(`^/api/(products|stores)/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`)

// This mode creates a new isolated Store and never opens configured private
// authorities, the caller-selected state file, or an existing user database.
func serveLocalPublicDebug(addr string) error {
	dir, err := os.MkdirTemp("", "ynx-shop-public-debug-")
	if err != nil {
		return err
	}
	store, err := commerce.Open(filepath.Join(dir, "state.json"))
	if err != nil {
		return err
	}
	public := commerce.NewServer(store, commerce.ServerConfig{}).Handler()
	log.Printf("isolated public debug Store: %s", dir)
	return (&http.Server{Addr: addr, Handler: composeLocalPublicDebugAPI(public), ReadHeaderTimeout: 5 * time.Second}).ListenAndServe()
}

// This explicit loopback-only debug surface never forwards a private route or
// caller headers. It does not supply a session, Source, or payment authority.
func composeLocalPublicDebugAPI(public http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if public == nil || r.Method != http.MethodGet || r.Host != "10.0.2.2:8095" || r.URL == nil || r.URL.RawPath != "" || r.ContentLength > 0 {
			http.Error(w, "local public debug request required", http.StatusBadRequest)
			return
		}
		p := r.URL.Path
		if p != "/api/capabilities" && p != "/api/products" && p != "/api/catalog/search" && !localPublicDetail.MatchString(p) {
			http.NotFound(w, r)
			return
		}
		if p != "/api/products" && p != "/api/catalog/search" && (r.URL.RawQuery != "" || r.URL.ForceQuery) {
			http.Error(w, "unexpected query", http.StatusBadRequest)
			return
		}
		anonymous := r.Clone(r.Context())
		anonymous.Header = make(http.Header)
		public.ServeHTTP(w, anonymous)
	})
}
