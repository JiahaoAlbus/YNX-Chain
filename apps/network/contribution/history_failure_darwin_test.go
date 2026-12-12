//go:build darwin

package contribution

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

// This adds history assertions to a NEW real worker/OS-monitor execution. It
// does not migrate the previous live-outcome regression to the public DTO.
func TestResourceHistoryFailureActualLimitStopAndCold(t *testing.T) {
	worker := buildBoundedComputeWorker(t)
	monitor, monitorPin := dispatchBudgetMonitor(t)
	f := dispatchBudgetFixture(t, worker, monitor, monitorPin)
	input := append([]byte(`{"PUBLIC":"`), bytes.Repeat([]byte("x"), 32<<10)...)
	input = append(input, []byte(`"}`)...)
	w := dispatchBudgetWork("PUBLIC-history-limit", "1", "5000", input)
	task, err := f.run(w, input, "PRIVATE-history-limit-nonce")
	original, found := f.fixed.runner.Record(w.Job)
	if !errors.Is(err, ErrLimit) || task.State != "UNKNOWN" || task.Failure != "LIMIT" || !found || original.Failure != ErrLimit.Error() || original.State != "failed" || original.Usage.Process == nil || !original.Usage.Process.Waited || original.Usage.Process.Monitor == nil || !original.Usage.Process.Monitor.Waited {
		t.Fatalf("real OS limit/child and monitor Wait not reached: task=%+v original=%+v error=%v", task, original, err)
	}
	t.Logf("PUBLIC actual real worker/monitor limit persisted: task=%s/%s original=%s/%s process=%+v", task.State, task.Failure, original.State, original.Failure, original.Usage.Process)
	detail, ok, err := f.fixed.runner.GetHistory(context.Background(), w.Job)
	if err != nil || !ok {
		t.Fatal(detail, ok, err)
	}
	raw, _ := json.Marshal(detail)
	if dir := os.Getenv("YNX_NETWORK_HISTORY_FAILURE_EVIDENCE_DIR"); dir != "" {
		if err := os.WriteFile(filepath.Join(dir, "PUBLIC_LIMIT_HISTORY.json"), raw, 0600); err != nil {
			t.Fatal(err)
		}
	}
	var dto map[string]any
	_ = json.Unmarshal(raw, &dto)
	if dto["failureCode"] != "LIMIT" || dto["failureRecorded"] != true || dto["state"] != "failed" || detail.Receipt != nil || detail.Result != nil {
		t.Fatalf("durable real failure lost from public history: %s", raw)
	}
	if err = f.fixed.runner.StopContribution(context.Background()); err != nil {
		t.Fatal(err)
	}
	stopped, _, err := f.fixed.runner.GetHistory(context.Background(), w.Job)
	if err != nil || !reflect.DeepEqual(detail, stopped) {
		t.Fatal("Stop rewrote original failed outcome", stopped, err)
	}
	f.cold(t)
	before, _ := os.ReadFile(f.fixed.path)
	calls := f.fixed.authority.calls
	cold, ok, err := f.fixed.runner.GetHistory(context.Background(), w.Job)
	if err != nil || !ok || !reflect.DeepEqual(detail, cold) {
		t.Fatal("cold lost original failure", cold, err)
	}
	page, err := f.fixed.runner.ListHistory(context.Background(), "", 50)
	if err != nil || len(page.Entries) != 1 || !reflect.DeepEqual(page.Entries[0], cold.HistorySummary) {
		t.Fatal(page, err)
	}
	prior, e := f.run(w, input, "PRIVATE-history-limit-nonce")
	after, _ := os.ReadFile(f.fixed.path)
	if e != nil || !reflect.DeepEqual(task, prior) || !bytes.Equal(before, after) || f.fixed.runner.executor.Executions() != 0 || f.fixed.authority.calls != calls {
		t.Fatal("history/cold UNKNOWN replayed", prior, e)
	}
	meter := f.fixed.runner.VerifyResourceMeter()
	if meter.ActiveWorkers != 0 || meter.ReservedMemoryBytes != 0 || meter.VerifiedJobs != 0 || meter.CPUServiceVerified || meter.Rewards != "NOT_AUTHORIZED" {
		t.Fatal(meter)
	}
}
