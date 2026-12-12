package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/resourceauthority"
)

func TestResourceStopNormalSourceWithoutRunner(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	source := resourceauthority.Open(ctx)
	defer source.Close(context.Background())
	before := source.Snapshot()
	if before.Current || before.CleanupPending || !before.PhysicalComplete {
		t.Fatalf("expected the normal empty Auth configuration: %+v", before)
	}
	temp, err := os.MkdirTemp("/tmp", "p09-stop-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(temp) })
	root, err := filepath.EvalSymlinks(temp)
	if err != nil {
		t.Fatal(err)
	}
	directory := filepath.Join(root, "ipc")
	server, err := startNativeServiceWithSource(ctx, directory, nil, nil, nil, source)
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close(context.Background())
	for _, test := range []struct{ operation, code, stop, record, request string }{
		{"resource_status", "UNAVAILABLE", "UNKNOWN", "NO_SESSION_RECORD", ""},
		{"resource_stop", "OK", "OK", "OK", "resource_stop"},
		{"resource_status", "UNAVAILABLE", "OK", "OK", "resource_stop"},
	} {
		result, err := localipc.Call(ctx, directory, localipc.Request{
			Version: localipc.Version, ID: test.operation, Operation: test.operation, Payload: json.RawMessage(`{}`),
		})
		if err != nil || !result.Peer.NativeIPCVerified || result.Result == nil {
			t.Fatalf("%s could not reach original Source independently of Runner: %+v %v", test.operation, result, err)
		}
		var body struct {
			Code              string                `json:"code"`
			StopOperation     string                `json:"stopOperation"`
			StopRecord        string                `json:"stopRecord"`
			StopRequestID     string                `json:"stopRequestId"`
			Meter             json.RawMessage       `json:"meter"`
			Capabilities      resourceCapabilitySet `json:"capabilities"`
			ProductionEnabled bool                  `json:"productionEnabled"`
		}
		if err := json.Unmarshal(result.Result.Payload, &body); err != nil {
			t.Fatal(err)
		}
		if body.Code != test.code || body.StopOperation != test.stop || body.StopRecord != test.record || body.StopRequestID != test.request || string(body.Meter) != "null" || body.Capabilities != (resourceCapabilitySet{}) || body.ProductionEnabled {
			t.Fatalf("%s claimed a measurement or capability: %s", test.operation, result.Result.Payload)
		}
	}
	after := source.Snapshot()
	if after != before {
		t.Fatalf("stop changed the existing Source outcome: before %+v, after %+v", before, after)
	}
	if err := server.Close(ctx); err != nil {
		t.Fatal(err)
	}
	absent, err := startNativeService(ctx, filepath.Join(root, "absent"), nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer absent.Close(context.Background())
	for _, op := range []string{"resource_status", "resource_stop"} {
		result, err := localipc.Call(ctx, filepath.Join(root, "absent"), localipc.Request{
			Version: localipc.Version, ID: op, Operation: op, Payload: json.RawMessage(`{}`),
		})
		if err == nil || result.Code != "DENIED" || !result.Peer.NativeIPCVerified {
			t.Fatalf("%s without any owner did not preserve denial: %+v %v", op, result, err)
		}
	}
}

func TestResourceStopSealsThenDrainsRunnerBeforeSource(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	sealed := false
	runnerEntered := make(chan struct{})
	release := make(chan struct{})
	sourceEntered := make(chan struct{})
	stopRunner := func(ctx context.Context) error {
		if !sealed {
			t.Error("Runner entered before Source owner was sealed")
		}
		close(runnerEntered)
		select {
		case <-release:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	closeSource := func(ctx context.Context) (bool, error) {
		close(sourceEntered)
		return true, nil
	}
	result := make(chan string, 1)
	go func() { result <- stopNativeResource(ctx, stopRunner, closeSource, func() { sealed = true }) }()
	<-runnerEntered
	select {
	case <-sourceEntered:
		t.Fatal("Source closed while original Runner was still draining")
	default:
	}
	close(release)
	if got := <-result; got != "OK" {
		t.Fatalf("drained original stop: %s", got)
	}
	select {
	case <-sourceEntered:
	default:
		t.Fatal("Source was not closed after Runner drained")
	}
}

func TestResourceStopReportsOriginalCompletion(t *testing.T) {
	ctx := context.Background()
	failure := errors.New("isolated original release failure")
	for _, test := range []struct {
		name      string
		runnerErr error
		complete  bool
		sourceErr error
		want      string
	}{
		{"both-closed", nil, true, nil, "OK"},
		{"source-closed-with-prior-failure", nil, true, failure, "RETIRED_WITH_PRIOR_FAILURE"},
		{"source-pending-with-failure", nil, false, failure, "UNKNOWN"},
		{"runner-pending", context.Canceled, true, nil, "UNKNOWN"},
	} {
		t.Run(test.name, func(t *testing.T) {
			got := stopNativeResource(ctx,
				func(context.Context) error { return test.runnerErr },
				func(context.Context) (bool, error) { return test.complete, test.sourceErr },
			)
			if got != test.want {
				t.Fatalf("stop code %q, want %q", got, test.want)
			}
		})
	}
}

func TestResourceStopOwnerRetainsOriginalAcrossCallerCancellation(t *testing.T) {
	for _, blocked := range []string{"runner", "source"} {
		t.Run(blocked, func(t *testing.T) {
			owner := &resourceStopOwner{}
			entered, release := make(chan struct{}), make(chan struct{})
			defer func() {
				select {
				case <-release:
				default:
					close(release)
				}
			}()
			var runners, sources atomic.Int32
			runner := func(context.Context) error {
				runners.Add(1)
				if blocked == "runner" {
					close(entered)
					<-release
				}
				return nil
			}
			source := func(context.Context) (bool, error) {
				sources.Add(1)
				if blocked == "source" {
					close(entered)
					<-release
				}
				return true, nil
			}
			ctx, cancel := context.WithCancel(context.Background())
			result := make(chan string, 1)
			go func() { result <- owner.stop(ctx, "original_request", runner, source) }()
			<-entered
			cancel()
			select {
			case got := <-result:
				if got != "UNKNOWN" {
					t.Fatal(got)
				}
			case <-time.After(time.Second):
				t.Fatal("canceled caller blocked")
			}
			if owner.snapshot() != "PENDING" || owner.requestID() != "original_request" {
				t.Fatal("lost original pending operation")
			}
			close(release)
			wait, done := context.WithTimeout(context.Background(), time.Second)
			defer done()
			if got := owner.stop(wait, "original_request", runner, source); got != "OK" {
				t.Fatalf("original readback: %s", got)
			}
			if owner.snapshot() != "OK" || owner.requestID() != "original_request" || runners.Load() != 1 || sources.Load() != 1 {
				t.Fatal("original operation was replaced")
			}
			if got := owner.stop(wait, "later_request", runner, source); got != "UNKNOWN" || runners.Load() != 1 || sources.Load() != 1 {
				t.Fatal("different request borrowed original completion", got)
			}
			if fresh := (&resourceStopOwner{}).snapshot(); fresh != "NO_SESSION_RECORD" {
				t.Fatalf("new session claimed prior result: %s", fresh)
			}
		})
	}
}

func TestResourceStopOwnerKeepsUnknownWithoutRetry(t *testing.T) {
	owner := &resourceStopOwner{}
	var calls atomic.Int32
	runner := func(context.Context) error { calls.Add(1); return errors.New("original stop failure") }
	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	if got := owner.stop(canceled, "canceled", runner, nil); got != "UNKNOWN" || calls.Load() != 0 || owner.snapshot() != "NO_SESSION_RECORD" || owner.requestID() != "" {
		t.Fatal("canceled request selected a stop")
	}
	if got := owner.stop(context.Background(), "original", runner, nil); got != "UNKNOWN" {
		t.Fatal(got)
	}
	if got := owner.stop(context.Background(), "later", runner, nil); got != "UNKNOWN" || calls.Load() != 1 || owner.requestID() != "original" {
		t.Fatal("unknown retried or replaced", got)
	}
}

func TestResourceStopFailureOrTimeoutDoesNotCloseSource(t *testing.T) {
	for _, failure := range []error{context.DeadlineExceeded, errors.New("original runner failed")} {
		closed := 0
		got := stopNativeResource(context.Background(), func(context.Context) error { return failure }, func(context.Context) (bool, error) { closed++; return true, nil })
		if got != "UNKNOWN" || closed != 0 {
			t.Fatalf("failed Runner released Source: %s %d", got, closed)
		}
	}
	owner := &resourceStopOwner{}
	if got := owner.waitOriginal(); got != "NO_SESSION_RECORD" {
		t.Fatal(got)
	}
	var calls atomic.Int32
	if got := owner.stop(context.Background(), "late", func(context.Context) error { calls.Add(1); return nil }, nil); got != "UNKNOWN" || calls.Load() != 0 {
		t.Fatal("shutdown admitted a late stop")
	}
}

func TestResourceShutdownUnknownKeepsFirstCauseAndDoesNotReplay(t *testing.T) {
	owner := &resourceStopOwner{}
	original := errors.New("PUBLIC original Runner drain failed")
	var stops, closes atomic.Int32
	if code := owner.stop(context.Background(), "original", func(context.Context) error { stops.Add(1); return original }, nil); code != "UNKNOWN" {
		t.Fatal(code)
	}
	entered, release := make(chan error, 1), make(chan struct{})
	result := make(chan error, 1)
	go func() {
		ready, err := drainResourceBeforeSource(owner, func(bool) error { closes.Add(1); return nil }, func(e error) { entered <- e; <-release })
		if ready {
			result <- errors.New("unknown reported drained")
			return
		}
		result <- err
	}()
	if cause := <-entered; !errors.Is(cause, original) {
		t.Fatalf("first cause lost: %v", cause)
	}
	if stops.Load() != 1 || closes.Load() != 0 {
		t.Fatal("original stop replayed or Runner closed")
	}
	close(release)
	if err := <-result; !errors.Is(err, original) {
		t.Fatal(err)
	}
}

func TestResourceShutdownRunnerCloseFailureRetainsCustody(t *testing.T) {
	owner := &resourceStopOwner{}
	want := errors.New("PUBLIC original Runner close failed")
	var calls atomic.Int32
	ready, err := drainResourceBeforeSource(owner, func(bool) error { calls.Add(1); return want }, func(got error) {
		if !errors.Is(got, want) {
			t.Errorf("first cause: %v", got)
		}
	})
	if ready || !errors.Is(err, want) || calls.Load() != 1 {
		t.Fatal(ready, err, calls.Load())
	}
}

func TestResourceShutdownUsesAlreadyDrainedRunner(t *testing.T) {
	owner := &resourceStopOwner{}
	var stops, closes atomic.Int32
	if got := owner.stop(context.Background(), "original", func(context.Context) error { stops.Add(1); return nil }, nil); got != "OK" {
		t.Fatal(got)
	}
	ready, err := drainResourceBeforeSource(owner, func(stopped bool) error {
		closes.Add(1)
		if !stopped {
			return errors.New("original drain lost")
		}
		return nil
	}, func(error) { t.Error("unexpected retention") })
	if !ready || err != nil || stops.Load() != 1 || closes.Load() != 1 {
		t.Fatal(ready, err, stops.Load(), closes.Load())
	}
}

func TestResourceShutdownRetainsPartialSourceFirstCause(t *testing.T) {
	owner := &resourceStopOwner{}
	want := errors.New("PUBLIC original Source close failed")
	var sourceCalls atomic.Int32
	if got := owner.stop(context.Background(), "original", nil, func(context.Context) (bool, error) { sourceCalls.Add(1); return false, want }); got != "UNKNOWN" {
		t.Fatal(got)
	}
	ready, err := drainResourceBeforeSource(owner, nil, func(got error) {
		if !errors.Is(got, want) {
			t.Errorf("Source first cause lost: %v", got)
		}
	})
	if ready || !errors.Is(err, want) || sourceCalls.Load() != 1 {
		t.Fatal(ready, err, sourceCalls.Load())
	}
}

// The owned child is only a PUBLIC shutdown fixture. It proves that an
// unconfirmed original stop keeps the helper process alive; no Source is real.
func TestResourceShutdownRetainsUnknownProcess(t *testing.T) {
	if os.Getenv("YNX_RESOURCE_HOLD_PUBLIC_FIXTURE") == "1" {
		owner := &resourceStopOwner{}
		owner.stop(context.Background(), "original", func(context.Context) error { return errors.New("PUBLIC pending") }, nil)
		drainResourceBeforeSource(owner, nil, func(err error) { fmt.Fprintln(os.Stdout, "HOLD_READY"); retainResourceCustody(err) })
		os.Exit(3)
	}
	child := exec.Command(os.Args[0], "-test.run=^TestResourceShutdownRetainsUnknownProcess$")
	child.Env = append(os.Environ(), "YNX_RESOURCE_HOLD_PUBLIC_FIXTURE=1")
	out, err := child.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = child.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = child.Process.Kill() }()
	marker := make(chan string, 1)
	go func() { line, _ := bufio.NewReader(out).ReadString('\n'); marker <- line }()
	select {
	case line := <-marker:
		if line != "HOLD_READY\n" {
			t.Fatalf("unexpected child: %q", line)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("child did not reach retention")
	}
	finished := make(chan error, 1)
	go func() { finished <- child.Wait() }()
	select {
	case err := <-finished:
		t.Fatalf("UNKNOWN exited instead of retaining owner: %v", err)
	case <-time.After(150 * time.Millisecond):
	}
	if err := child.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	select {
	case <-finished:
	case <-time.After(3 * time.Second):
		t.Fatal("owned fixture did not exit after kill")
	}
}
