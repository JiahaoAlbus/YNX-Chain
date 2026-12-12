package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	networkweb "github.com/JiahaoAlbus/YNX-Chain/apps/network/web"
)

func TestNetworkEmbeddedShellBundleNormalEndpoint(t *testing.T) {
	_, server := fixture(t, "https://rpc.example") // no RPC/API call; actual normal helper ServeHTTP
	expected, err := fs.ReadFile(networkweb.Assets(), "sw.js")
	if err != nil {
		t.Fatal(err)
	}
	response, err := http.Get(server.URL + "/sw.js")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(response.Body, 128<<10))
	if err != nil || response.StatusCode != 200 || !bytes.Equal(raw, expected) {
		t.Fatal("normal HTTP did not serve exact generated Assets worker", err)
	}
	if response.Header.Get("Cache-Control") != "no-store" || response.Header.Get("X-Content-Type-Options") != "nosniff" || !strings.Contains(response.Header.Get("Content-Type"), "javascript") {
		t.Fatal("normal worker lost headers", response.Header)
	}
	prefix := "const BUNDLE = "
	start := bytes.Index(raw, []byte(prefix))
	if start < 0 {
		t.Fatal("no generated bundle")
	}
	line := bytes.SplitN(raw[start+len(prefix):], []byte(";\n"), 2)[0]
	var bundle struct {
		Version string `json:"version"`
		Assets  []struct {
			Path   string `json:"path"`
			Bytes  int    `json:"bytes"`
			SHA256 string `json:"sha256"`
		} `json:"assets"`
	}
	if json.Unmarshal(line, &bundle) != nil || len(bundle.Version) != 64 || len(bundle.Assets) < 10 {
		t.Fatal("actual normal worker manifest invalid")
	}
	for _, asset := range bundle.Assets {
		if strings.Contains(asset.Path, "?") || strings.HasPrefix(asset.Path, "/api/") || !strings.HasPrefix(asset.Path, "/") {
			t.Fatal("non-shell path")
		}
		name := strings.TrimPrefix(asset.Path, "/")
		if name == "" {
			name = "index.html"
		}
		body, err := fs.ReadFile(networkweb.Assets(), name)
		if err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256(body)
		if len(body) != asset.Bytes || hex.EncodeToString(sum[:]) != asset.SHA256 {
			t.Fatal("normal manifest not bound to actual embedded bytes", name)
		}
	}
	if out := os.Getenv("YNX_NETWORK_OFFLINE_EVIDENCE_DIR"); out != "" {
		if err = os.WriteFile(filepath.Join(out, "NORMAL_HELPER_SW.js"), raw, 0600); err != nil {
			t.Fatal(err)
		}
		headers, _ := json.Marshal(response.Header)
		if err = os.WriteFile(filepath.Join(out, "NORMAL_HELPER_SW_HEADERS.json"), headers, 0600); err != nil {
			t.Fatal(err)
		}
	}
	t.Logf("actual normal helper GET /sw.js: %d fixed asset bindings; unchanged Root/Source/API permissions", len(bundle.Assets))
}
