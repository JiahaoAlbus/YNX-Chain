package contribution

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

type historyPublicAuthority struct {
	mu             sync.Mutex
	issuer, person ed25519.PublicKey
	calls          int
}

func (a *historyPublicAuthority) VerifyManifest(_ context.Context, _ string, body, sig []byte) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.calls++
	if !ed25519.Verify(a.issuer, body, sig) {
		return ErrDenied
	}
	return nil
}
func (a *historyPublicAuthority) VerifyConsent(_ context.Context, _ string, body, sig []byte) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.calls++
	if !ed25519.Verify(a.person, body, sig) {
		return ErrDenied
	}
	return nil
}

type historyPublicFixture struct {
	runner         *Runner
	authority      *historyPublicAuthority
	issuer, person ed25519.PrivateKey
	path           string
}

func newHistoryPublicFixture(t *testing.T) *historyPublicFixture {
	t.Helper()
	ip, ik, _ := ed25519.GenerateKey(rand.Reader)
	pp, pk, _ := ed25519.GenerateKey(rand.Reader)
	f := &historyPublicFixture{authority: &historyPublicAuthority{issuer: ip, person: pp}, issuer: ik, person: pk, path: filepath.Join(t.TempDir(), "history.json")}
	var err error
	f.runner, err = NewControlledSandbox(f.path, f.authority)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = f.runner.Close() })
	return f
}
func (f *historyPublicFixture) add(t *testing.T, id string, verify bool) Record {
	t.Helper()
	input := []byte("PUBLIC fixed original bytes")
	w := Work{Job: id, Kind: "verify_chunk", Issuer: "PUBLIC-issuer", Input: Bind(input), Limits: Limits{CPUMilli: "1000", MemoryBytes: strconv.Itoa(len(input) + fixedMemory), StorageBytes: "0", EgressBytes: "0", DurationMillis: "5000"}, ExpiresAt: time.Now().Add(time.Hour).UTC().Format(time.RFC3339Nano)}
	c := Consent{Principal: "PUBLIC-person", Job: id, Manifest: Bind(ManifestPayload(w)), Limits: w.Limits, ExpiresAt: w.ExpiresAt, Nonce: "PRIVATE-NONCE-" + id, Allow: true}
	if _, err := f.runner.StartContribution(context.Background(), w, c, ed25519.Sign(f.issuer, ManifestPayload(w)), ed25519.Sign(f.person, ConsentPayload(c)), input); err != nil {
		t.Fatal(err)
	}
	if err := f.runner.Wait(context.Background()); err != nil {
		t.Fatal(err)
	}
	record, _ := f.runner.Record(id)
	if verify {
		if _, err := f.runner.VerifyWorkReceipt(context.Background(), id, record.Result, input); err != nil {
			t.Fatal(err)
		}
		record, _ = f.runner.Record(id)
	}
	return record
}

func TestResourceHistoryActualReceiptReadonlyAndCold(t *testing.T) {
	f := newHistoryPublicFixture(t)
	original := f.add(t, "PUBLIC-job:1", true)
	before, _ := os.ReadFile(f.path)
	f.authority.mu.Lock()
	calls := f.authority.calls
	f.authority.mu.Unlock()
	page, err := f.runner.ListHistory(context.Background(), "", 20)
	if err != nil || len(page.Entries) != 1 || page.Entries[0].State != "verified" || page.Entries[0].Class != SandboxClass || page.Entries[0].CreatedAt != nil || page.Entries[0].UpdatedAt != nil {
		t.Fatal(page, err)
	}
	detail, found, err := f.runner.GetHistory(context.Background(), original.Work.Job)
	if err != nil || !found || detail.Receipt == nil || detail.Receipt.ID != original.Receipt.ID || detail.Receipt.VerifiedBytes != original.Work.Input.Bytes || detail.Result == nil || *detail.Result != original.Result {
		t.Fatal(detail, found, err)
	}
	raw, _ := json.Marshal(detail)
	for _, secret := range []string{"consentNonce", "PRIVATE-NONCE", "manifestOriginal", "consentOriginal", "claimOriginal", "firstCause", "cleanupFailure", "signature", "process"} {
		if bytes.Contains(raw, []byte(secret)) {
			t.Fatal("private field exposed", secret, string(raw))
		}
	}
	detail.Receipt.ID = "caller-mutated"
	detail.Result.Output.Bytes = "caller-mutated"
	again, _, _ := f.runner.GetHistory(context.Background(), original.Work.Job)
	if again.Receipt.ID != original.Receipt.ID || again.Result.Output.Bytes != original.Result.Output.Bytes {
		t.Fatal("caller mutated original")
	}
	after, _ := os.ReadFile(f.path)
	f.authority.mu.Lock()
	newCalls := f.authority.calls
	f.authority.mu.Unlock()
	if !bytes.Equal(before, after) || newCalls != calls {
		t.Fatal("history wrote or called authority")
	}
	if err = f.runner.StopContribution(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, _, err = f.runner.GetHistory(context.Background(), original.Work.Job); err != nil {
		t.Fatal("revocation hid history", err)
	}
	if err = f.runner.Close(); err != nil {
		t.Fatal(err)
	}
	cold, err := NewDisabled(f.path)
	if err != nil {
		t.Fatal(err)
	}
	defer cold.Close()
	row, found, err := cold.GetHistory(context.Background(), original.Work.Job)
	if err != nil || !found || row.State != "historical" || row.Receipt == nil || row.Receipt.ID != original.Receipt.ID || cold.VerifyResourceMeter().ActiveWorkers != 0 || cold.VerifyResourceMeter().VerifiedJobs != 0 {
		t.Fatal("cold history reexecuted/promoted", row, err)
	}
	if _, _, err = f.runner.GetHistory(context.Background(), original.Work.Job); !errors.Is(err, ErrHistoryUnavailable) {
		t.Fatal("closed owner reported history success", err)
	}
}
func TestResourceHistoryPaginationSnapshotBoundsAndInvalid(t *testing.T) {
	f := newHistoryPublicFixture(t)
	for i := 0; i < 24; i++ {
		f.add(t, fmt.Sprintf("PUBLIC-%03d-%s", i, strings.Repeat("x", 90)), false)
	}
	first, err := f.runner.ListHistory(context.Background(), "", 1)
	if err != nil || len(first.Entries) != 1 || first.NextCursor == "" {
		t.Fatal(first, err)
	}
	seen := map[string]bool{}
	cursor := ""
	for {
		page, err := f.runner.ListHistory(context.Background(), cursor, 50)
		if err != nil {
			t.Fatal(err)
		}
		encoded, _ := json.Marshal(page)
		if len(encoded) > resourceHistoryPageBudget {
			t.Fatal("history budget", len(encoded))
		}
		for _, row := range page.Entries {
			if seen[row.ID] {
				t.Fatal("duplicate history ID")
			}
			seen[row.ID] = true
		}
		if page.NextCursor == "" {
			break
		}
		cursor = page.NextCursor
	}
	if len(seen) != 24 {
		t.Fatal("history missing original IDs", len(seen))
	}
	f.add(t, "PUBLIC-new-original", false)
	if _, err = f.runner.ListHistory(context.Background(), first.NextCursor, 1); !errors.Is(err, ErrHistoryStale) {
		t.Fatal("mixed snapshot", err)
	}
	for _, limit := range []int{-1, 51} {
		if _, err = f.runner.ListHistory(context.Background(), "", limit); !errors.Is(err, ErrInvalid) {
			t.Fatal("bad limit", err)
		}
	}
	for _, cursor := range []string{"invalid!", strings.Repeat("x", 513)} {
		if _, err = f.runner.ListHistory(context.Background(), cursor, 20); !errors.Is(err, ErrInvalid) {
			t.Fatal("bad cursor", err)
		}
	}
	if _, ok, err := f.runner.GetHistory(context.Background(), "missing-original"); ok || err != nil {
		t.Fatal("missing ID fabricated", ok, err)
	}
	if _, _, err := f.runner.GetHistory(context.Background(), "/private/journal"); !errors.Is(err, ErrInvalid) {
		t.Fatal("path accepted", err)
	}
	if err = os.WriteFile(f.path, []byte("PRIVATE tampered journal"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = f.runner.ListHistory(context.Background(), "", 20); !errors.Is(err, ErrHistoryUnavailable) {
		t.Fatal("tampered durable store ignored", err)
	}
}
func TestResourceHistoryOriginalUnknownRedactionNoReplay(t *testing.T) {
	// Build the real fixed worker with a bounded cold-cache budget. This test
	// stops at partial claim and must never execute it; the binary is still real
	// and pinned by the original constructor rather than a fake executor.
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	worker := filepath.Join(dir, processWorkerName)
	buildCtx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	command := exec.CommandContext(buildCtx, filepath.Join(runtime.GOROOT(), "bin/go"), "build", "-mod=readonly", "-trimpath", "-buildvcs=false", "-p", "1", "-o", worker, ".")
	command.Dir = "../wasmworker"
	command.Env = append(os.Environ(), "GOTOOLCHAIN=local", "GOMAXPROCS=2", "CGO_ENABLED=0")
	if cache := os.Getenv("YNX_NETWORK_WORKER_GOMODCACHE"); cache != "" {
		command.Env = append(command.Env, "GOMODCACHE="+cache)
	}
	if output, err := command.CombinedOutput(); err != nil {
		t.Fatalf("real history worker build: %v %s", err, output)
	}
	manifest, consent, input := publicOriginalDocuments(t, "PUBLIC-unknown-history")
	claim := &publicOriginalClaim{raw: publicOnceRaw(t, manifest, consent), complete: true}
	source := &publicOriginalSource{manifest: manifest, consent: consent, input: input, claimValue: claim, claimErr: errors.New("PRIVATE protected claim partial")}
	r := publicOriginalRunner(t, worker, filepath.Join(t.TempDir(), "original.json"), source)
	record, err := originalPublicStart(r)
	if err == nil || record.State != "unknown" || source.claimCalls != 1 {
		t.Fatal("no original UNKNOWN", record, err)
	}
	before, _ := os.ReadFile(r.path)
	row, found, err := r.GetHistory(context.Background(), record.Work.Job)
	if err != nil || !found || row.State != "unknown" || row.Class != OriginalLocalClass || !row.FailureRecorded {
		t.Fatal(row, found, err)
	}
	raw, _ := json.Marshal(row)
	for _, secret := range []string{"PRIVATE", "claimOriginal", "consentOriginal", "manifestOriginal", "consentNonce", "nonce", "principal"} {
		if bytes.Contains(raw, []byte(secret)) {
			t.Fatal("original private authorization exposed", secret, string(raw))
		}
	}
	if _, err = r.ListHistory(context.Background(), "", 20); err != nil {
		t.Fatal(err)
	}
	after, _ := os.ReadFile(r.path)
	if !bytes.Equal(before, after) || source.claimCalls != 1 || r.executor.Executions() != 0 {
		t.Fatal("history replayed original UNKNOWN")
	}
}
