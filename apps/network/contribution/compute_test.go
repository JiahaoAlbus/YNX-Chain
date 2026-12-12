package contribution

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"testing"
	"time"
)

func computeEnvelope(algorithm string, data []byte) []byte {
	b, _ := json.Marshal(ComputeInput{1, algorithm, base64.StdEncoding.EncodeToString(data)})
	return b
}

func TestBoundedComputeStrictClosedEnvelope(t *testing.T) {
	valid := computeEnvelope(ComputeFNV1a32, []byte("PUBLIC"))
	for _, raw := range [][]byte{[]byte(`{"version":1,"algorithm":"wasi","data":"YQ=="}`), []byte(`{"version":1,"algorithm":"fnv1a32-v1","data":"YQ==","module":"/tmp/code"}`), []byte(`{"version":1,"version":1,"algorithm":"fnv1a32-v1","data":"YQ=="}`), []byte(`{"version":1,"algorithm":"fnv1a32-v1","data":"YR=="}`), []byte(`{"version":1,"algorithm":"fnv1a32-v1","data":""}`), append([]byte(" "), valid...), append(append([]byte{}, valid...), valid...)} {
		if _, _, err := decodeCompute(raw); err == nil {
			t.Fatalf("open/ambiguous envelope accepted: %s", raw)
		}
	}
	for _, algorithm := range []string{ComputeFNV1a32, ComputeHistogram} {
		in, data, err := decodeCompute(computeEnvelope(algorithm, []byte{0, 255, 1}))
		if err != nil || in.Algorithm != algorithm || !bytes.Equal(data, []byte{0, 255, 1}) {
			t.Fatal(in, data, err)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if out, _, err := independentCompute(ctx, valid, 1000); err == nil || out != nil {
		t.Fatal("cancelled verification emitted result")
	}
}

func TestBoundedComputeActualPinnedLifecycleAndIndependentReceipt(t *testing.T) {
	worker := buildBoundedComputeWorker(t)
	raw, err := os.ReadFile(worker)
	if err != nil {
		t.Fatal(err)
	}
	pin := sha256.Sum256(raw)
	for _, algorithm := range []string{ComputeHistogram, ComputeFNV1a32} {
		t.Run(algorithm, func(t *testing.T) {
			f := newHistoryPublicFixture(t)
			executor, err := NewPinnedWASMExecutor(worker, hex.EncodeToString(pin[:]))
			if err != nil {
				t.Fatal(err)
			}
			f.runner.executor = executor
			data := bytes.Repeat([]byte{0, 255, 9, 17}, 4097)
			input := computeEnvelope(algorithm, data)
			w := Work{Job: "PUBLIC-compute-" + algorithm, Kind: BoundedComputeKind, Issuer: "PUBLIC-issuer", Input: Bind(input), Limits: Limits{"1000", strconv.Itoa(MaxMemoryBytes), "0", "0", "5000"}, ExpiresAt: time.Now().Add(time.Hour).UTC().Format(time.RFC3339Nano)}
			c := Consent{Principal: "PUBLIC-person", Job: w.Job, Manifest: Bind(ManifestPayload(w)), Limits: w.Limits, ExpiresAt: w.ExpiresAt, Nonce: "one-compute-" + algorithm, Allow: true}
			start := func() error {
				_, e := f.runner.StartContribution(context.Background(), w, c, ed25519.Sign(f.issuer, ManifestPayload(w)), ed25519.Sign(f.person, ConsentPayload(c)), input)
				return e
			}
			if err = start(); err != nil {
				t.Fatal(err)
			}
			if err = f.runner.Wait(context.Background()); err != nil {
				t.Fatal(err)
			}
			rec, _ := f.runner.Record(w.Job)
			expected, _, err := independentCompute(context.Background(), input, 1000)
			if err != nil || rec.State != "submitted" || rec.Result.Output != Bind(expected) || rec.Result.Input != Bind(input) || rec.Usage.Process == nil || !rec.Usage.Process.Waited || executor.Executions() != 1 {
				t.Fatalf("actual child/result: %+v err=%v", rec, err)
			}
			// A checksum-consistent forged result still fails independent math.
			forged := rec
			forged.Result.Output = Bind(make([]byte, len(expected)))
			f.runner.mu.Lock()
			f.runner.data.Jobs[w.Job] = forged
			f.runner.mu.Unlock()
			if _, err = f.runner.VerifyWorkReceipt(context.Background(), w.Job, forged.Result, input); err == nil {
				t.Fatal("forged math accepted")
			}
			f.runner.mu.Lock()
			f.runner.data.Jobs[w.Job] = rec
			f.runner.mu.Unlock()
			p, err := f.runner.VerifyWorkReceipt(context.Background(), w.Job, rec.Result, input)
			if err != nil || p.Class != SandboxClass || p.VerifiedBytes != uint64(len(input)) {
				t.Fatal(p, err)
			}
			again, err := f.runner.VerifyWorkReceipt(context.Background(), w.Job, rec.Result, input)
			if err != nil || again.ID != p.ID || f.runner.VerifyResourceMeter().VerifiedJobs != 1 {
				t.Fatal("duplicate verification recounted", err)
			}
			if err = start(); err != nil || executor.Executions() != 1 {
				t.Fatal("same original job replay", err)
			}
			if err = f.runner.Close(); err != nil {
				t.Fatal(err)
			}
			cold, err := NewDisabled(f.path)
			if err != nil {
				t.Fatal(err)
			}
			defer cold.Close()
			h, found, err := cold.GetHistory(context.Background(), w.Job)
			if err != nil || !found || h.State != "historical" || h.Kind != BoundedComputeKind || h.Class != SandboxClass || cold.VerifyResourceMeter().VerifiedJobs != 0 {
				t.Fatal("cold metadata restored authority", h, err)
			}
			if _, err = cold.StartContribution(context.Background(), w, c, []byte("x"), []byte("x"), input); !errors.Is(err, ErrDenied) {
				t.Fatal("disabled default accepted compute", err)
			}
			if _, err = cold.VerifyWorkReceipt(context.Background(), w.Job, rec.Result, input); !errors.Is(err, ErrDenied) {
				t.Fatal("cold verification restored consent", err)
			}
		})
	}
	// The original same Worker still receives its exact legacy invocation.
	executor, err := NewPinnedWASMExecutor(worker, hex.EncodeToString(pin[:]))
	if err != nil {
		t.Fatal(err)
	}
	defer executor.Close()
	input := []byte(`{"PUBLIC":true}`)
	out, usage, err := executor.Execute(context.Background(), input, Limits{"1000", strconv.Itoa(MaxMemoryBytes), "0", "0", "5000"})
	want, _, _ := independentHistogram(context.Background(), input, 1000)
	if err != nil || !bytes.Equal(out, want) || usage.Process == nil || !usage.Process.Waited {
		t.Fatal("legacy pinned worker invocation regressed", err)
	}
}

func buildBoundedComputeWorker(t *testing.T) string {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	worker := filepath.Join(dir, processWorkerName)
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, filepath.Join(runtime.GOROOT(), "bin/go"), "build", "-mod=readonly", "-trimpath", "-buildvcs=false", "-p", "1", "-o", worker, ".")
	cmd.Dir = "../wasmworker"
	cmd.Env = append(os.Environ(), "GOTOOLCHAIN=local", "GOMAXPROCS=2", "CGO_ENABLED=0")
	if cache := os.Getenv("YNX_NETWORK_WORKER_GOMODCACHE"); cache != "" {
		cmd.Env = append(cmd.Env, "GOMODCACHE="+cache)
	}
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("controlled new profile worker: %v %s", err, out)
	}
	return worker
}

func TestBoundedComputeOwnedChildStopAndDeadline(t *testing.T) {
	worker := buildBoundedComputeWorker(t)
	raw, err := os.ReadFile(worker)
	if err != nil {
		t.Fatal(err)
	}
	pin := sha256.Sum256(raw)
	for _, mode := range []string{"stop", "deadline"} {
		t.Run(mode, func(t *testing.T) {
			e, err := NewPinnedWASMExecutor(worker, hex.EncodeToString(pin[:]))
			if err != nil {
				t.Fatal(err)
			}
			defer e.Close()
			input := computeEnvelope(ComputeFNV1a32, bytes.Repeat([]byte{0, 255, 9, 17}, 1<<20))
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			limits := Limits{"1", strconv.Itoa(MaxMemoryBytes), "0", "0", "5000"}
			if mode == "deadline" {
				limits.DurationMillis = "500"
			}
			type outcome struct {
				out   []byte
				usage Usage
				err   error
			}
			done := make(chan outcome, 1)
			go func() { out, u, err := e.executeCompute(ctx, input, limits); done <- outcome{out, u, err} }()
			if mode == "stop" {
				until := time.Now().Add(3 * time.Second)
				for {
					_, started, _ := e.LocalProcess()
					if started {
						break
					}
					if time.Now().After(until) {
						t.Fatal("owned fixed child never started")
					}
					time.Sleep(time.Millisecond)
				}
				stopCtx, stopCancel := context.WithTimeout(context.Background(), time.Second)
				defer stopCancel()
				if err = e.Stop(stopCtx); err != nil {
					t.Fatal(err)
				}
			}
			result := <-done
			if result.err == nil || result.out != nil || result.usage.Process == nil || !result.usage.Process.Waited {
				t.Fatalf("partial task falsely completed: %+v", result)
			}
			want := context.Canceled
			if mode == "deadline" {
				want = context.DeadlineExceeded
			}
			if !errors.Is(result.err, want) {
				t.Fatalf("unrelated failure substituted for %s: %v", mode, result.err)
			}
			if active, _, _ := e.LocalProcess(); active {
				t.Fatal("completed Wait retained active child")
			}
			if mode == "stop" {
				if _, _, err = e.executeCompute(context.Background(), input, limits); !errors.Is(err, ErrStopped) {
					t.Fatal("Stop admission reopened", err)
				}
			}
		})
	}
}
