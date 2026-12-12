//go:build darwin

package contribution

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strconv"
	"testing"
	"time"
)

func dispatchBudgetMonitor(t *testing.T) (string, string) {
	t.Helper()
	dir := objectTestDir(t)
	path := filepath.Join(dir, processMonitorName)
	cmd := exec.Command("/usr/bin/clang", "-Wall", "-Wextra", "-Werror", "../qa/resource_monitor.c", "-o", path)
	if raw, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("original Darwin read-only monitor compile: %v %s", err, raw)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	pin := sha256.Sum256(raw)
	return path, hex.EncodeToString(pin[:])
}

func dispatchBudgetFixture(t *testing.T, worker, monitor, monitorPin string) *dispatchFixture {
	t.Helper()
	f := newDispatchFixture(t, worker)
	if err := f.fixed.runner.executor.Close(); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(worker)
	if err != nil {
		t.Fatal(err)
	}
	pin := sha256.Sum256(raw)
	f.fixed.runner.executor, err = NewOSLimitedWASMExecutor(worker, hex.EncodeToString(pin[:]), monitor, monitorPin)
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func dispatchBudgetWork(job, cpu, millis string, input []byte) Work {
	return Work{job, PublicBlockHistogramKind, "PUBLIC-issuer", Bind(input),
		Limits{cpu, strconv.Itoa(MaxMemoryBytes), "0", "0", millis}, time.Now().Add(time.Hour).UTC().Format(time.RFC3339Nano)}
}

// Existing cmd CI selects ^TestControlledTaskDispatcher, including this target.
// Only explicit controlled authorities with real temporary signatures execute;
// neither the actual OS monitor nor local receipts grant production authority.
func TestControlledTaskDispatcherOwnedBudgetLifecycle(t *testing.T) {
	worker := buildBoundedComputeWorker(t)
	monitor, monitorPin := dispatchBudgetMonitor(t)
	t.Run("monitor-limit", func(t *testing.T) {
		f := dispatchBudgetFixture(t, worker, monitor, monitorPin)
		input := append([]byte(`{"PUBLIC":"`), bytes.Repeat([]byte("x"), 32<<10)...)
		input = append(input, []byte(`"}`)...)
		work := dispatchBudgetWork("PUBLIC-budget-limit", "1", "5000", input)
		record, err := f.run(work, input, "PUBLIC-limit-nonce")
		original, found := f.fixed.runner.Record(work.Job)
		t.Logf("PUBLIC actual dispatcher error=%v task=%s/%s original=%s/%s process=%+v", err, record.State, record.Failure, original.State, original.Failure, original.Usage.Process)
		if !found || original.State != "failed" || original.Failure != ErrLimit.Error() || original.Usage.Process == nil || !original.Usage.Process.Waited || original.Usage.Process.Monitor == nil || !original.Usage.Process.Monitor.Waited {
			t.Fatalf("no actual sampled CPU limit/owned Wait was observed: %+v", original)
		}
		if !errors.Is(err, ErrLimit) || record.State != "UNKNOWN" || record.Failure != "LIMIT" || record.Compute != nil {
			t.Fatalf("normal dispatcher replaced original execution limit with unrelated receipt failure: %+v %v", record, err)
		}
		meter := f.fixed.runner.VerifyResourceMeter()
		if meter.ActiveWorkers != 0 || meter.ReservedMemoryBytes != 0 || meter.VerifiedJobs != 0 || meter.CPUServiceVerified || meter.Rewards != "NOT_AUTHORIZED" {
			t.Fatal("limit outcome released quota early or invented verified service", meter)
		}
		if err := f.d.Wait(context.Background()); err != nil {
			t.Fatal(err)
		}
		// A rejected worker returns its actual admission/memory slot, so a NEW
		// signed job can run. The original limited job itself remains lookup-only.
		nextInput := []byte(`{"PUBLIC":"new-authorized-job"}`)
		next := dispatchBudgetWork("PUBLIC-after-limit", "1000", "5000", nextInput)
		if nextRecord, e := f.run(next, nextInput, "PUBLIC-after-limit-nonce"); e != nil || nextRecord.State != "LOCAL_COMPUTE_VERIFIED" {
			t.Fatal("completed worker limit retained stale quota", nextRecord, e)
		}
		f.cold(t)
		if err := f.fixed.runner.waitExecution(context.Background(), work.Job); !errors.Is(err, errExecutionUnknown) {
			t.Fatal("cold journal invented a live execution outcome", err)
		}
		before, _ := os.ReadFile(f.d.path)
		old, e := f.run(work, input, "PUBLIC-limit-nonce")
		after, _ := os.ReadFile(f.d.path)
		if e != nil || !reflect.DeepEqual(old, record) || !bytes.Equal(before, after) || f.fixed.runner.executor.Executions() != 0 {
			t.Fatal("cold limited UNKNOWN replayed or changed", old, e)
		}
	})
	t.Run("cancel-wait-quota-cold", func(t *testing.T) {
		f := dispatchBudgetFixture(t, worker, monitor, monitorPin)
		input := append([]byte(`{"PUBLIC":"`), bytes.Repeat([]byte("x"), 3<<20)...)
		input = append(input, []byte(`"}`)...)
		work := dispatchBudgetWork("PUBLIC-budget-cancel", "100", "5000", input)
		consent, manifestSig, consentSig := f.consent(work, "PUBLIC-cancel-nonce")
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		accounting := make(chan processDiagnostic, 1)
		releaseAccounting := make(chan struct{})
		defer func() {
			select {
			case <-releaseAccounting:
			default:
				close(releaseAccounting)
			}
		}()
		f.fixed.runner.executor.diagnostic = func(observed processDiagnostic) { accounting <- observed; <-releaseAccounting }
		type outcome struct {
			record TaskRecord
			err    error
		}
		done := make(chan outcome, 1)
		go func() {
			rec, e := f.d.Run(ctx, work, consent, manifestSig, consentSig, input, nil)
			done <- outcome{rec, e}
		}()
		until := time.Now().Add(4 * time.Second)
		for {
			active, started, released := f.fixed.runner.executor.LocalProcess()
			if active && started && released > 0 {
				break
			}
			select {
			case finished := <-done:
				t.Fatal("actual worker ended before cancellation control", finished)
			default:
			}
			if time.Now().After(until) {
				t.Fatal("no owned worker/input release before cancel")
			}
			time.Sleep(time.Millisecond)
		}
		cancel()
		var waited processDiagnostic
		select {
		case waited = <-accounting:
		case <-time.After(3 * time.Second):
			t.Fatal("cancel did not reach owned child/monitor Wait")
		}
		if waited.Usage.Process == nil || !waited.Usage.Process.Waited || waited.Usage.Process.Monitor == nil || !waited.Usage.Process.Monitor.Waited {
			t.Fatal("cancel invented physical child/monitor drain", waited)
		}
		meter := f.fixed.runner.VerifyResourceMeter()
		if meter.ActiveWorkers != 1 || meter.ReservedMemoryBytes != MaxMemoryBytes {
			t.Fatal("quota released before actual accounting/final journal completion", meter)
		}
		waitCtx, stopWait := context.WithTimeout(context.Background(), 10*time.Millisecond)
		if e := f.d.Wait(waitCtx); !errors.Is(e, context.DeadlineExceeded) {
			t.Fatal("unfinished accounting treated as complete", e)
		}
		stopWait()
		close(releaseAccounting)
		finished := <-done
		f.fixed.runner.executor.diagnostic = nil
		if !errors.Is(finished.err, context.Canceled) || finished.record.State != "UNKNOWN" || finished.record.Failure != "CANCELLED" || finished.record.Compute != nil {
			t.Fatal("cancel lost original cause or invented completion", finished)
		}
		meter = f.fixed.runner.VerifyResourceMeter()
		if meter.ActiveWorkers != 0 || meter.ReservedMemoryBytes != 0 || meter.VerifiedJobs != 0 || meter.CPUServiceVerified {
			t.Fatal("cancel retained quota or verified service", meter)
		}
		nextInput := []byte(`{"PUBLIC":"after-cancel"}`)
		next := dispatchBudgetWork("PUBLIC-after-cancel", "1000", "5000", nextInput)
		if rec, e := f.run(next, nextInput, "PUBLIC-after-cancel-nonce"); e != nil || rec.State != "LOCAL_COMPUTE_VERIFIED" {
			t.Fatal("new authorized task could not use released quota", rec, e)
		}
		f.cold(t)
		calls := f.fixed.authority.calls
		before, _ := os.ReadFile(f.d.path)
		old, e := f.run(work, input, "PUBLIC-cancel-nonce")
		after, _ := os.ReadFile(f.d.path)
		if e != nil || !reflect.DeepEqual(old, finished.record) || !bytes.Equal(before, after) || f.fixed.runner.executor.Executions() != 0 || f.fixed.authority.calls != calls {
			t.Fatal("cold cancelled UNKNOWN obtained new authority/process", old, e)
		}
	})
	t.Run("static-bounds-no-claim", func(t *testing.T) {
		f := newDispatchFixture(t, "")
		input := []byte(`{"PUBLIC":true}`)
		for _, which := range []string{"cpu", "memory", "egress", "duration", "store-space"} {
			work := dispatchBudgetWork("PUBLIC-reject-"+which, "1000", "5000", input)
			owned := input
			switch which {
			case "cpu":
				work.Limits.CPUMilli = "1001"
			case "memory":
				work.Limits.MemoryBytes = "1"
			case "egress":
				work.Limits.EgressBytes = "1"
			case "duration":
				work.Limits.DurationMillis = "5001"
			case "store-space":
				work, owned = objectTestWork("PUBLIC-reject-store", "PUBLIC-reject-object", []byte("PUBLIC bytes"))
				work.Limits.StorageBytes = "0"
			}
			if _, e := f.run(work, owned, "PUBLIC-unspent-nonce"); !errors.Is(e, ErrLimit) {
				t.Fatal(which, e)
			}
		}
		if len(f.d.data.Jobs) != 0 || len(f.d.data.Nonces) != 0 || len(f.fixed.runner.data.Jobs) != 0 || f.fixed.authority.calls != 0 {
			t.Fatal("static limit consumed claim/consent/worker")
		}
		store, owned := objectTestWork("PUBLIC-after-bounds", "PUBLIC-after-bounds-object", []byte("PUBLIC bytes"))
		if rec, e := f.run(store, owned, "PUBLIC-unspent-nonce"); e != nil || rec.State != "LOCAL_STORED_AND_READ_BACK" || rec.Store == nil {
			t.Fatal("rejected bounds burned exact nonce", rec, e)
		}
	})
}
