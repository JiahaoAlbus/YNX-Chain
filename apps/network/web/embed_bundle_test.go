package web

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func TestEmbeddedShellVersionBindsRuntimeBytes(t *testing.T) {
	worker, err := fs.ReadFile(Assets(), "sw.js")
	if err != nil {
		t.Fatal(err)
	}
	runtime, err := fs.ReadFile(Assets(), "app.js")
	if err != nil {
		t.Fatal(err)
	}
	// Save the actual compiled embed, not a moving source-tree reconstruction.
	if out := os.Getenv("YNX_NETWORK_OFFLINE_EVIDENCE_DIR"); out != "" {
		err = fs.WalkDir(Assets(), ".", func(name string, entry fs.DirEntry, e error) error {
			if e != nil {
				return e
			}
			if entry.IsDir() {
				return nil
			}
			raw, e := fs.ReadFile(Assets(), name)
			if e != nil {
				return e
			}
			p := filepath.Join(out, "actual-embedded", filepath.FromSlash(name))
			if e = os.MkdirAll(filepath.Dir(p), 0700); e != nil {
				return e
			}
			return os.WriteFile(p, raw, 0600)
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	sum := sha256.Sum256(runtime)
	if !strings.Contains(string(worker), hex.EncodeToString(sum[:])) {
		t.Fatal("actual served service worker does not bind embedded app.js content; unchanged worker can retain old offline UI after runtime upgrade")
	}
}

func TestEmbeddedShellEveryEmbeddedFileChangesWorker(t *testing.T) {
	original := embeddedSnapshot(t)
	first, err := newBundleAssets(original)
	if err != nil {
		t.Fatal(err)
	}
	for name, file := range original {
		changed := make(fstest.MapFS, len(original))
		for key, value := range original {
			changed[key] = value
		}
		copyFile := *file
		copyFile.Data = append(bytes.Clone(file.Data), []byte("\nPUBLIC controlled byte delta\n")...)
		changed[name] = &copyFile
		next, err := newBundleAssets(changed)
		if err != nil {
			t.Fatal(name, err)
		}
		if bytes.Equal(first.worker, next.worker) {
			t.Fatal("embedded content upgrade did not change worker", name)
		}
	}
	// fs.WalkDir order is lexical; map insertion order must not affect identity.
	if second, err := newBundleAssets(embeddedSnapshot(t)); err != nil || !bytes.Equal(first.worker, second.worker) {
		t.Fatal("nondeterministic bundle", err)
	}
}

func embeddedSnapshot(t *testing.T) fstest.MapFS {
	t.Helper()
	files := fstest.MapFS{}
	if err := fs.WalkDir(assets, ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			return nil
		}
		raw, err := fs.ReadFile(assets, name)
		if err == nil {
			files[name] = &fstest.MapFile{Data: raw, Mode: 0444}
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return files
}

func TestEmbeddedShellAssetsAndHandlerSameReadOnlyWorker(t *testing.T) {
	if err := fstest.TestFS(Assets(), "index.html", "sw.js", "icons/arrow-left.svg"); err != nil {
		t.Fatal(err)
	}
	expected, err := fs.ReadFile(Assets(), "sw.js")
	if err != nil {
		t.Fatal(err)
	}
	file, err := Assets().Open("sw.js")
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	direct, err := io.ReadAll(file)
	if err != nil || !bytes.Equal(direct, expected) {
		t.Fatal("Open returned raw worker template", err)
	}
	info, err := file.Stat()
	if err != nil || info.Size() != int64(len(expected)) {
		t.Fatal("Open/Stat mismatched generated worker", err)
	}
	stat, err := fs.Stat(Assets(), "sw.js")
	if err != nil || stat.Size() != info.Size() {
		t.Fatal(stat, err)
	}
	check := func(entries []fs.DirEntry) {
		t.Helper()
		found := false
		for _, entry := range entries {
			if entry.Name() == "sw.js" {
				got, err := entry.Info()
				if err != nil || got.Size() != info.Size() {
					t.Fatal("directory entry exposed raw template size", err)
				}
				found = true
			}
		}
		if !found {
			t.Fatal("sw.js missing")
		}
	}
	entries, err := fs.ReadDir(Assets(), ".")
	if err != nil {
		t.Fatal(err)
	}
	check(entries)
	root, err := Assets().Open(".")
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	entries, err = root.(fs.ReadDirFile).ReadDir(-1)
	if err != nil {
		t.Fatal(err)
	}
	check(entries)
	expected[0] ^= 1
	again, _ := fs.ReadFile(Assets(), "sw.js")
	if bytes.Equal(expected, again) {
		t.Fatal("ReadFile returned mutable owner bytes")
	}
	server := httptest.NewServer(Handler())
	defer server.Close()
	response, err := http.Get(server.URL + "/sw.js")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	actual, err := io.ReadAll(response.Body)
	if err != nil || response.StatusCode != 200 || !bytes.Equal(actual, again) || strings.Contains(string(actual), bundleMarker) {
		t.Fatal("HTTP/Assets mismatch", err)
	}
	for _, name := range []string{"../sw.js", "/sw.js", "missing.js"} {
		if _, err := Assets().Open(name); err == nil {
			t.Fatal("invalid FS path accepted", name)
		}
	}
}

func TestEmbeddedShellRejectsInvalidBuildTemplate(t *testing.T) {
	for _, mode := range []string{"missing-index", "missing-marker", "duplicate-marker", "embedded-api"} {
		files := embeddedSnapshot(t)
		switch mode {
		case "missing-index":
			delete(files, "index.html")
		case "missing-marker":
			files["sw.js"] = &fstest.MapFile{Data: []byte("PUBLIC no marker")}
		case "duplicate-marker":
			files["sw.js"] = &fstest.MapFile{Data: []byte(bundleMarker + bundleMarker)}
		case "embedded-api":
			files["api/status"] = &fstest.MapFile{Data: []byte("PUBLIC forbidden API cache")}
		}
		if _, err := newBundleAssets(files); err == nil {
			t.Fatal("invalid fixed bundle silently accepted", mode)
		}
	}
}

func TestEmbeddedShellActualGeneratedWorkerLifecycle(t *testing.T) {
	files := embeddedSnapshot(t)
	second := embeddedSnapshot(t)
	second["app.js"] = &fstest.MapFile{Data: append(bytes.Clone(second["app.js"].Data), []byte("\n// PUBLIC controlled bundle two\n")...), Mode: 0444}
	type version struct {
		Source string            `json:"source"`
		Files  map[string][]byte `json:"files"`
	}
	var versions []version
	for _, snapshot := range []fstest.MapFS{files, second} {
		bundle, err := newBundleAssets(snapshot)
		if err != nil {
			t.Fatal(err)
		}
		v := version{Source: string(bundle.worker), Files: map[string][]byte{}}
		for name, file := range snapshot {
			v.Files[name] = file.Data
		}
		versions = append(versions, v)
	}
	directory := t.TempDir()
	if out := os.Getenv("YNX_NETWORK_OFFLINE_EVIDENCE_DIR"); out != "" {
		directory = out
	}
	raw, err := json.Marshal(struct {
		Versions []version `json:"versions"`
	}{versions})
	if err != nil {
		t.Fatal(err)
	}
	fixture := filepath.Join(directory, "ACTUAL_GO_WORKER_BUNDLES.json")
	if err = os.WriteFile(fixture, raw, 0600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, "node", "--test", "offline-shell.test.mjs")
	command.Env = append(os.Environ(), "YNX_NETWORK_OFFLINE_FIXTURE="+fixture)
	result, err := command.CombinedOutput()
	if out := os.Getenv("YNX_NETWORK_OFFLINE_EVIDENCE_DIR"); out != "" {
		if e := os.WriteFile(filepath.Join(out, "ACTUAL_GO_WORKER_LIFECYCLE.stdout"), result, 0600); e != nil {
			t.Fatal(e)
		}
	}
	if err != nil {
		t.Fatalf("actual generated worker lifecycle: %v %s", err, result)
	}
	t.Log(string(result))
}
