package cloud

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestP04OCIOriginalObservationArtifactFence(t *testing.T) {
	for _, mode := range []string{"status-corrupt", "logs-corrupt", "logs-replaced", "logs-restore-mtime", "logs-policy", "project-corrupt", "project-policy", "status-cancelled"} {
		t.Run(mode, func(t *testing.T) {
			// PUBLIC engine-command seam plus actual held artifact filesystem. No real
			// Docker/Root/signature/resource creation is claimed by this fixture.
			m := publicIDEOCIFixture(t)
			if _, err := m.e.ApplyExisting(context.Background(), m.p, bytes.NewReader(m.body), func() error { return nil }); err != nil {
				t.Fatal(err)
			}
			op := m.operation()
			file := filepath.Join(m.e.cfg.StorageRoot, m.e.name(m.p.RequestID, m.p.ApprovalSHA256), "artifact.mjs")
			info, err := os.Stat(file)
			if err != nil {
				t.Fatal(err)
			}
			changed := false
			mutate := func() {
				if changed {
					return
				}
				changed = true
				if strings.HasSuffix(mode, "policy") {
					m.row.Config.User = "0"
					return
				}
				if mode == "logs-replaced" {
					if err := os.Rename(file, file+".original"); err != nil {
						t.Fatal(err)
					}
					if err := os.WriteFile(file, m.body, 0444); err != nil {
						t.Fatal(err)
					}
					return
				}
				if err := os.Chmod(file, 0644); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(file, bytes.Repeat([]byte("X"), len(m.body)), 0644); err != nil {
					t.Fatal(err)
				}
				if mode == "logs-restore-mtime" {
					if err := os.WriteFile(file, m.body, 0644); err != nil {
						t.Fatal(err)
					}
				}
				if err := os.Chmod(file, 0444); err != nil {
					t.Fatal(err)
				}
				if err := os.Chtimes(file, info.ModTime(), info.ModTime()); err != nil {
					t.Fatal(err)
				}
			}
			base := m.e.run
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			m.e.run = func(c context.Context, args ...string) ([]byte, error) {
				if args[0] == "logs" {
					mutate()
				}
				if mode == "status-cancelled" && args[0] == "inspect" {
					cancel()
				}
				return base(c, args...)
			}
			var accepted bool
			switch {
			case strings.HasPrefix(mode, "status"):
				if mode == "status-corrupt" {
					mutate()
				}
				_, err = m.e.ObserveOriginal(ctx, op)
				accepted = err == nil
			case strings.HasPrefix(mode, "logs"):
				var body []byte
				body, err = m.e.Logs(ctx, op, 4096)
				accepted = err == nil || len(body) != 0
			case strings.HasPrefix(mode, "project"):
				m.e.cfg.RuntimeOrigin = "https://public-runtime.separate.test"
				m.e.cfg.HTTPPort = 18081
				m.e.input = func(context.Context, []byte, ...string) ([]byte, error) {
					mutate()
					return []byte("HTTP/1.1 200 OK\r\nContent-Length: 11\r\n\r\nPUBLIC_BODY"), nil
				}
				var response *http.Response
				response, err = m.e.RoundTripProject(ctx, op, &http.Request{Method: "GET", URL: &url.URL{Path: "/"}, Header: make(http.Header)})
				accepted = err == nil || response != nil
				if response != nil {
					response.Body.Close()
				}
			}
			if accepted {
				t.Fatal("unqualified original observation escaped", mode, err)
			}
			if m.creates != 1 || m.starts != 1 {
				t.Fatal("failed observation replayed create/start")
			}
		})
	}
}

func TestP04OCIOriginalObservationHealthyPaths(t *testing.T) {
	m := publicIDEOCIFixture(t)
	ctx := context.Background()
	if _, err := m.e.ApplyExisting(ctx, m.p, bytes.NewReader(m.body), func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	op := m.operation()
	result, err := m.e.ObserveOriginal(ctx, op)
	if err != nil || result.State != "running" {
		t.Fatal("normal original status refused", result, err)
	}
	body, err := m.e.Logs(ctx, op, 4096)
	if err != nil || !bytes.Contains(body, []byte("PUBLIC_ADAPTER_LOG")) {
		t.Fatal("normal original logs refused", err)
	}
	m.e.cfg.RuntimeOrigin = "https://public-runtime.separate.test"
	m.e.cfg.HTTPPort = 18081
	m.e.input = func(context.Context, []byte, ...string) ([]byte, error) {
		return []byte("HTTP/1.1 200 OK\r\nContent-Length: 11\r\n\r\nPUBLIC_BODY"), nil
	}
	response, err := m.e.RoundTripProject(ctx, op, &http.Request{Method: "GET", URL: &url.URL{Path: "/"}, Header: make(http.Header)})
	if err != nil {
		t.Fatal(err)
	}
	body, err = io.ReadAll(response.Body)
	response.Body.Close()
	if err != nil || string(body) != "PUBLIC_BODY" {
		t.Fatal("normal original project response changed", err)
	}
	m.e.cfg.RuntimeOrigin = ""
	m.row.State.Running = false
	m.row.State.Status = "exited"
	m.row.State.ExitCode = 0
	result, err = m.e.ObserveOriginal(ctx, op)
	if err != nil || result.State != "completed" || result.ExitCode == nil || *result.ExitCode != 0 {
		t.Fatal("normal original recovery refused", result, err)
	}
	if m.creates != 1 || m.starts != 1 {
		t.Fatal("observation recreated original")
	}
}

func TestP04ObservationSnapshotIgnoresAccessTimeOnly(t *testing.T) {
	m := publicIDEOCIFixture(t)
	ctx := context.Background()
	if _, err := m.e.ApplyExisting(ctx, m.p, bytes.NewReader(m.body), func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	observation, err := m.e.beginOriginalRuntimeObservation(ctx, m.operation())
	if err != nil {
		t.Fatal(err)
	}
	defer observation.artifact.file.Close()
	observation.artifact.verified.Atim.Sec--
	if err = observation.artifact.assertVerifiedIdentity(); err != nil {
		t.Fatal("read access time treated as a mutation", err)
	}
	observation.artifact.verified.Ctim.Sec--
	if err = observation.artifact.assertVerifiedIdentity(); err == nil {
		t.Fatal("change time was discarded with access time")
	}
}

func TestP04UsageOriginalArtifactChangeDuringMetricRead(t *testing.T) {
	m := publicIDEOCIFixture(t)
	ctx := context.Background()
	if _, err := m.e.ApplyExisting(ctx, m.p, bytes.NewReader(m.body), func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	op := m.operation()
	file := filepath.Join(m.e.cfg.StorageRoot, m.e.name(m.p.RequestID, m.p.ApprovalSHA256), "artifact.mjs")
	root, err := os.MkdirTemp("/tmp", "p04-observed-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(root)
	socket := filepath.Join(root, "engine.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	var mutate atomic.Bool
	var requests atomic.Int32
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.URL.Path != "/containers/"+op.DeploymentID+"/stats" {
			http.NotFound(w, r)
			return
		}
		requests.Add(1)
		if mutate.Load() {
			if e := os.Chmod(file, 0644); e != nil {
				t.Error(e)
				w.WriteHeader(500)
				return
			}
			if e := os.WriteFile(file, bytes.Repeat([]byte("X"), len(m.body)), 0644); e != nil {
				t.Error(e)
				w.WriteHeader(500)
				return
			}
			if e := os.Chmod(file, 0444); e != nil {
				t.Error(e)
				w.WriteHeader(500)
				return
			}
		}
		json.NewEncoder(w).Encode(map[string]any{"read": time.Now().UTC(), "cpu_stats": map[string]any{"cpu_usage": map[string]any{"total_usage": 12000000}}, "memory_stats": map[string]any{"usage": 4096}})
	})}
	go server.Serve(listener)
	defer server.Close()
	m.e.cfg.Socket = socket
	sample, err := m.e.ObserveUsage(ctx, op)
	if err != nil || sample.CPUms != "12" || sample.InstanceID != op.DeploymentID {
		t.Fatal("normal private Unix metric refused", sample, err)
	}
	mutate.Store(true)
	sample, err = m.e.ObserveUsage(ctx, op)
	if err == nil || sample.InstanceID != "" {
		t.Fatal("metric escaped after original artifact changed", sample, err)
	}
	if requests.Load() != 2 || m.creates != 1 || m.starts != 1 {
		t.Fatal("metric recovery retried effects")
	}
}
