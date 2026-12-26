package main

import (
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"os"
	"strings"
)

// This is an extra boundary around the opt-in local example. It never issues
// a Cloud session and is not installed on a normal server or V2 listener.
type localPreviewBinding struct {
	parent io.Reader
	value  string
}

func readLocalPreviewBinding(parent *os.File) (*localPreviewBinding, error) {
	info, err := parent.Stat()
	if err != nil || info.Mode()&os.ModeNamedPipe == 0 {
		return nil, errors.New("expected launcher pipe")
	}
	var raw [32]byte
	if _, err = io.ReadFull(parent, raw[:]); err != nil || raw == ([32]byte{}) {
		return nil, errors.New("expected a fresh launch value")
	}
	return &localPreviewBinding{parent: parent, value: hex.EncodeToString(raw[:])}, nil
}

func (b *localPreviewBinding) watch(cancel func()) {
	// EOF on abrupt launcher exit, a read failure or further protocol data
	// all retire this instance through the normal graceful shutdown path.
	var one [1]byte
	_, _ = b.parent.Read(one[:])
	cancel()
}

func publicPreviewContent(r *http.Request) bool {
	if r.Method != http.MethodGet || r.URL.RawPath != "" || r.URL.RawQuery != "" || r.URL.ForceQuery {
		return false
	}
	const prefix = "/cloud/api/v1/shares/share_"
	const suffix = "/content"
	value, ok := strings.CutPrefix(r.URL.Path, prefix)
	if !ok {
		return false
	}
	value, ok = strings.CutSuffix(value, suffix)
	if !ok || len(value) != 24 || strings.ToLower(value) != value {
		return false
	}
	_, err := hex.DecodeString(value)
	return err == nil
}

func (b *localPreviewBinding) guard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// This route still checks the original link capability, expiry,
		// revocation, object state and egress through the normal API.
		if publicPreviewContent(r) {
			next.ServeHTTP(w, r)
			return
		}
		bound := false
		seen := 0
		for _, c := range r.Cookies() {
			if c.Name == "ynx_cloud_local" {
				seen++
				bound = subtle.ConstantTimeCompare([]byte(c.Value), []byte(b.value)) == 1
			}
		}
		if !bound || seen != 1 {
			http.Error(w, "Open the local Cloud app to access this workspace.", http.StatusForbidden)
			return
		}
		r.Header.Del("Cookie")
		next.ServeHTTP(w, r)
	})
}
