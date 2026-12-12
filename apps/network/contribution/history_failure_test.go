package contribution

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestResourceHistoryFailureClosedReasonAndFirstCause(t *testing.T) {
	cases := []struct{ cause, code string }{
		{"", ""}, {ErrLimit.Error(), "LIMIT"}, {context.Canceled.Error(), "CANCELLED"}, {context.DeadlineExceeded.Error(), "DEADLINE"},
		{ErrStopped.Error(), "STOPPED"}, {ErrDenied.Error(), "DENIED"}, {ErrInvalid.Error(), "INVALID_REPORT"}, {ErrOSLimits.Error(), "OS_LIMITS_UNAVAILABLE"},
		{"prior process stopped; usage is a lower bound, no automatic replay", "PROCESS_INTERRUPTED"},
		{"PRIVATE /Users/private/claim LIMIT: local resource bound exceeded", "UNKNOWN"}, {ErrLimit.Error() + "\nPRIVATE cleanup proof", "UNKNOWN"},
	}
	for _, tc := range cases {
		for _, state := range []string{"unknown", "stopped", "failed", "interrupted"} {
			record := Record{State: state, Failure: tc.cause}
			row := publicHistoryRecord("PUBLIC-only-projection", record)
			if row.State != state || row.FailureRecorded != (tc.cause != "") || (row.FailureCode == nil) != (tc.code == "") || row.FailureCode != nil && *row.FailureCode != tc.code {
				t.Fatalf("wrong closed reason: %+v", row)
			}
			raw, _ := json.Marshal(row)
			if bytes.Contains(raw, []byte("PRIVATE")) || bytes.Contains(raw, []byte("/Users")) {
				t.Fatal("raw error exposed", string(raw))
			}
		}
	}
	first := Record{State: "unknown", Failure: context.Canceled.Error(), Original: &OriginalRecord{FirstCause: "PRIVATE protected source unavailable", CleanupFailure: ErrLimit.Error()}}
	row := publicHistoryRecord("PUBLIC-first", first)
	if row.FailureCode == nil || *row.FailureCode != "UNKNOWN" || row.State != "unknown" {
		t.Fatal("cleanup replaced original cause", row)
	}
	first.Original.FirstCause = ErrLimit.Error()
	row = publicHistoryRecord("PUBLIC-first", first)
	if row.FailureCode == nil || *row.FailureCode != "LIMIT" {
		t.Fatal(row)
	}
	*row.FailureCode = "caller-mutated"
	again := publicHistoryRecord("PUBLIC-first", first)
	if *again.FailureCode != "LIMIT" || first.Original.FirstCause != ErrLimit.Error() {
		t.Fatal("projection aliased original")
	}
}

// A real signed local job is stopped after the original journal has claimed it
// but while its cancellable input binding is still in progress. No fake record
// injection, Source or execution success is used to manufacture this outcome.
func TestResourceHistoryFailureStopDuringPreparingAndCold(t *testing.T) {
	f := newHistoryPublicFixture(t)
	input := bytes.Repeat([]byte("PUBLIC bytes."), 1<<14)
	w := Work{Job: "PUBLIC-history-stop", Kind: "verify_chunk", Issuer: "PUBLIC-issuer", Input: Bind(input), Limits: Limits{"1", "25165824", "0", "0", "5000"}, ExpiresAt: time.Now().Add(time.Hour).UTC().Format(time.RFC3339Nano)}
	c := Consent{Principal: "PUBLIC-person", Job: w.Job, Manifest: Bind(ManifestPayload(w)), Limits: w.Limits, ExpiresAt: w.ExpiresAt, Nonce: "PRIVATE-stopped-once", Allow: true}
	done := make(chan error, 1)
	go func() {
		_, e := f.runner.StartContribution(context.Background(), w, c, ed25519.Sign(f.issuer, ManifestPayload(w)), ed25519.Sign(f.person, ConsentPayload(c)), input)
		done <- e
	}()
	// Always cancel and join our exact goroutine, including assertion failures.
	t.Cleanup(func() {
		_ = f.runner.StopContribution(context.Background())
		select {
		case <-done:
		default:
		}
	})
	until := time.Now().Add(3 * time.Second)
	for {
		if rec, ok := f.runner.Record(w.Job); ok && rec.State == "preparing" {
			break
		}
		select {
		case e := <-done:
			t.Fatal("no active claimed binding", e)
		default:
		}
		if time.Now().After(until) {
			t.Fatal("no claimed job")
		}
		time.Sleep(time.Millisecond)
	}
	preparing, ok, err := f.runner.GetHistory(context.Background(), w.Job)
	if err != nil || !ok || preparing.State != "preparing" || preparing.FailureCode != nil {
		t.Fatal(preparing, err)
	}
	if err = f.runner.StopContribution(context.Background()); err != nil {
		t.Fatal(err)
	}
	if e := <-done; !errors.Is(e, context.Canceled) {
		t.Fatal("stop lost actual cancellation", e)
	}
	row, ok, err := f.runner.GetHistory(context.Background(), w.Job)
	if err != nil || !ok || row.State != "stopped" || row.FailureCode == nil || *row.FailureCode != "CANCELLED" || row.Result != nil || row.Receipt != nil {
		t.Fatal(row, err)
	}
	before, _ := os.ReadFile(f.path)
	calls := f.authority.calls
	page, err := f.runner.ListHistory(context.Background(), "", 50)
	if err != nil || len(page.Entries) != 1 || !reflect.DeepEqual(page.Entries[0], row.HistorySummary) {
		t.Fatal(page, err)
	}
	after, _ := os.ReadFile(f.path)
	if !bytes.Equal(before, after) || f.authority.calls != calls {
		t.Fatal("read invoked authority/wrote history")
	}
	if err = f.runner.Close(); err != nil {
		t.Fatal(err)
	}
	cold, err := NewDisabled(f.path)
	if err != nil {
		t.Fatal(err)
	}
	defer cold.Close()
	detail, ok, err := cold.GetHistory(context.Background(), w.Job)
	if err != nil || !ok || !reflect.DeepEqual(row, detail) || cold.VerifyResourceMeter().ActiveWorkers != 0 || cold.VerifyResourceMeter().VerifiedJobs != 0 {
		t.Fatal("cold stop lost original status", detail, err)
	}
	if dir := os.Getenv("YNX_NETWORK_HISTORY_FAILURE_EVIDENCE_DIR"); dir != "" {
		raw, _ := json.Marshal(detail)
		if err := os.WriteFile(filepath.Join(dir, "PUBLIC_STOPPED_HISTORY.json"), raw, 0600); err != nil {
			t.Fatal(err)
		}
	}
}

func TestResourceHistoryFailurePageBoundAndUnknownRedaction(t *testing.T) {
	// Existing real signed jobs supply valid journal records. Fault injection is
	// explicitly local test DATA; no task is ever rerun or promoted to success.
	f := newHistoryPublicFixture(t)
	for i := 0; i < 16; i++ {
		f.add(t, "PUBLIC-bound-"+strings.Repeat("x", 100)+string(rune('a'+i)), false)
	}
	f.runner.mu.Lock()
	for id, rec := range f.runner.data.Jobs {
		rec.State = "unknown"
		rec.Result = Result{}
		rec.Failure = "PRIVATE raw protected proof " + strings.Repeat("X", 256)
		f.runner.data.Jobs[id] = rec
	}
	err := f.runner.persist()
	f.runner.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	before, _ := os.ReadFile(f.path)
	count := 0
	cursor := ""
	for {
		page, err := f.runner.ListHistory(context.Background(), cursor, 50)
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := json.Marshal(page)
		if len(raw) > resourceHistoryPageBudget || bytes.Contains(raw, []byte("PRIVATE")) {
			t.Fatal("unbounded/private failure page")
		}
		for _, row := range page.Entries {
			if row.State != "unknown" || row.FailureCode == nil || *row.FailureCode != "UNKNOWN" || row.ReceiptID != nil {
				t.Fatal(row)
			}
			count++
		}
		if page.NextCursor == "" {
			break
		}
		cursor = page.NextCursor
	}
	after, _ := os.ReadFile(f.path)
	if count != 16 || !bytes.Equal(before, after) {
		t.Fatal("lost history or rewrote UNKNOWN", count)
	}
}
