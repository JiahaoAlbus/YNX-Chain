package resourceauthority

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/contribution"
	auth "github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/authresourcesource"
)

type lateObservedSource struct {
	*publicSource
	entered, release chan struct{}
	err              error
}

func (s *lateObservedSource) Current(context.Context) error {
	close(s.entered)
	<-s.release
	return s.err
}

func TestInFlightSourceObservationFencesTransfer(t *testing.T) {
	s := &lateObservedSource{publicSource: &publicSource{complete: true}, entered: make(chan struct{}), release: make(chan struct{}), err: errors.New("PUBLIC late observation failure")}
	o := adopt(context.Background(), s, nil, true)
	observed := make(chan Status, 1)
	go func() { observed <- o.Observe(context.Background()) }()
	<-s.entered
	runner, err := o.transferOriginal(context.Background(), func(source) (*contribution.Runner, error) {
		t.Fatal("constructor crossed active observation")
		return nil, nil
	})
	if !errors.Is(err, ErrSourceBusy) || runner != nil {
		t.Fatal(runner, err)
	}
	close(s.release)
	status := <-observed
	if status.Current || !status.PhysicalComplete || s.retires != 1 || s.closes != 1 {
		t.Fatalf("failed original observation did not retain and close its owner: %+v", status)
	}
	if r, err := o.transferOriginal(context.Background(), func(source) (*contribution.Runner, error) { t.Fatal("failure was replaced"); return nil, nil }); r != nil || err == nil {
		t.Fatal("failed Source transferred")
	}
}

func TestTransferAfterSuccessfulObservationDrains(t *testing.T) {
	s := &lateObservedSource{publicSource: &publicSource{complete: true}, entered: make(chan struct{}), release: make(chan struct{})}
	o := adopt(context.Background(), s, nil, true)
	done := make(chan Status, 1)
	go func() { done <- o.Observe(context.Background()) }()
	<-s.entered
	if _, err := o.transferOriginal(context.Background(), func(source) (*contribution.Runner, error) { t.Fatal("active observation"); return nil, nil }); !errors.Is(err, ErrSourceBusy) {
		t.Fatal(err)
	}
	close(s.release)
	if status := <-done; !status.Current {
		t.Fatal(status)
	}
	runner, err := o.transferOriginal(context.Background(), func(source) (*contribution.Runner, error) { return &contribution.Runner{}, nil })
	if err != nil || runner == nil {
		t.Fatal(err)
	}
	if done, err := o.Close(context.Background()); done || !errors.Is(err, ErrSourceTransferred) || s.closes != 0 {
		t.Fatal(done, err)
	}
}

// PUBLIC private ports exercise custody only; they are not a production Source.
func TestOriginalSourceExclusiveTransfer(t *testing.T) {
	s := &publicSource{complete: true}
	o := adopt(context.Background(), s, nil, true)
	entered, release := make(chan struct{}), make(chan struct{})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	result := make(chan *contribution.Runner, 1)
	go func() {
		r, _ := o.transferOriginal(ctx, func(got source) (*contribution.Runner, error) {
			if got != s {
				t.Error("original Source replaced")
			}
			close(entered)
			<-release
			return &contribution.Runner{}, nil
		})
		result <- r
	}()
	<-entered
	closed := make(chan error, 1)
	go func() { _, err := o.Close(context.Background()); closed <- err }()
	select {
	case <-closed:
		t.Fatal("close crossed in-flight custody transfer")
	case <-time.After(20 * time.Millisecond):
	}
	cancel() // A late cancellation cannot discard a constructed original owner.
	close(release)
	if r := <-result; r == nil {
		t.Fatal("late constructed Runner lost")
	}
	if err := <-closed; !errors.Is(err, ErrSourceTransferred) {
		t.Fatalf("old Owner closed transferred Source: %v", err)
	}
	if s.retires != 0 || s.closes != 0 {
		t.Fatal("Source closed by old Owner")
	}
	if st := o.Snapshot(); st.Current || st.PhysicalComplete {
		t.Fatalf("transfer reported Source completion: %+v", st)
	}
	if p, _ := o.ReviewAvailability(); p {
		t.Fatal("transferred Owner allowed review")
	}
	if _, err := o.transferOriginal(context.Background(), func(source) (*contribution.Runner, error) { t.Fatal("duplicate constructor"); return nil, nil }); !errors.Is(err, ErrSourceTransferred) {
		t.Fatal(err)
	}
}

func TestOriginalSourceTransferFailureRetainsSameOwner(t *testing.T) {
	s := &publicSource{complete: true}
	o := adopt(context.Background(), s, nil, true)
	want := errors.New("PUBLIC constructor failure")
	if _, err := o.transferOriginal(context.Background(), func(got source) (*contribution.Runner, error) {
		if got != s {
			t.Fatal("Source changed")
		}
		return nil, want
	}); !errors.Is(err, want) {
		t.Fatal(err)
	}
	if st := o.Snapshot(); !st.Current || st.PhysicalComplete || o.source != s {
		t.Fatalf("failure transferred custody: %+v", st)
	}
	if done, err := o.Close(context.Background()); !done || err != nil || s.closes != 1 {
		t.Fatal(done, err)
	}
}

func TestTransferPreservesSpecificFailureWithoutInventingMissingSource(t *testing.T) {
	for _, want := range []error{contribution.ErrUnsupported, errors.New("PUBLIC path failure"), context.Canceled} {
		s := &publicSource{complete: true}
		o := adopt(context.Background(), s, nil, true)
		runner, err := o.transferOriginal(context.Background(), func(source) (*contribution.Runner, error) { return nil, want })
		if runner != nil || !errors.Is(err, want) || errors.Is(err, auth.ErrNotSupplied) || !o.Snapshot().Current || s.retires != 0 || s.closes != 0 {
			t.Fatalf("specific failure was rewritten or custody changed: %v", err)
		}
		if done, err := o.Close(context.Background()); !done || err != nil {
			t.Fatal(done, err)
		}
	}
	s := &publicSource{complete: true}
	o := adopt(context.Background(), s, nil, true)
	if runner, err := o.transferOriginal(context.Background(), func(source) (*contribution.Runner, error) { return nil, nil }); runner != nil || !errors.Is(err, auth.ErrNotSupplied) {
		t.Fatal("missing constructor result was not refused", err)
	}
	if done, err := o.Close(context.Background()); !done || err != nil {
		t.Fatal(done, err)
	}
}

func TestPartialOriginalRunnerKeepsCustodyOnError(t *testing.T) {
	s := &publicSource{complete: true}
	o := adopt(context.Background(), s, nil, true)
	want := errors.New("PUBLIC partial constructor")
	original := &contribution.Runner{}
	runner, err := o.transferOriginal(context.Background(), func(source) (*contribution.Runner, error) { return original, want })
	if runner != original || !errors.Is(err, want) {
		t.Fatal("partial Runner lost", runner, err)
	}
	if done, err := o.Close(context.Background()); done || !errors.Is(err, ErrSourceTransferred) || s.closes != 0 {
		t.Fatal("Source closed by former owner", done, err)
	}
}

func TestTransferOriginalCurrentFailureRetiresSameSource(t *testing.T) {
	s := &publicSource{complete: true}
	o := adopt(context.Background(), s, nil, true)
	want := errors.New("PUBLIC original current failed")
	runner, err := o.transferAndRetire(context.Background(), func(source) (*contribution.Runner, error) {
		return nil, &contribution.OriginalSourceCurrentError{Cause: want}
	})
	status := o.Snapshot()
	if runner != nil || !errors.Is(err, want) || status.Current || status.Code != "NOT_ADMITTED" || status.FirstCauseCode != "SOURCE_ERROR" || !status.PhysicalComplete || s.retires != 1 || s.closes != 1 || o.first != want {
		t.Fatalf("original failure was lost or Source replaced: %+v err=%v", status, err)
	}
}

func TestTransferConstructorAndCallerFailuresDoNotRetireSource(t *testing.T) {
	for _, kind := range []string{"executor", "path", "canceled"} {
		t.Run(kind, func(t *testing.T) {
			s := &publicSource{complete: true}
			o := adopt(context.Background(), s, nil, true)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			_, err := o.transferAndRetire(ctx, func(source) (*contribution.Runner, error) {
				if kind == "canceled" {
					cancel()
					return nil, &contribution.OriginalSourceCurrentError{Cause: context.Canceled, CallerCanceled: true}
				}
				return nil, errors.New("PUBLIC " + kind + " failure")
			})
			if err == nil || !o.Snapshot().Current || s.retires != 0 || s.closes != 0 {
				t.Fatalf("%s failure retired Source: %+v %v", kind, o.Snapshot(), err)
			}
			if done, err := o.Close(context.Background()); !done || err != nil {
				t.Fatal(done, err)
			}
		})
	}
}
