package main

import (
	"context"
	"math"
	"sync/atomic"
	"testing"
	"time"
)

func TestPacedSubmissionProceedsWhileConfirmationIsBlocked(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	results := make([]transactionResult, 3)
	submitted := make(chan int, 3)
	confirmGate := make(chan struct{})
	finished := make(chan pacedStatistics, 1)
	go func() {
		finished <- runPacedTransactions(ctx, options{concurrency: 1, observers: 1, offeredRate: 256}, time.Now(), results,
			func(i int) (time.Time, bool) { start := time.Now(); submitted <- i; return start, true },
			func(_ int, _ time.Time) {
				select {
				case <-confirmGate:
				case <-ctx.Done():
				}
			})
	}()
	// A closed submit-and-confirm loop would deadlock after the first callback.
	for i := 0; i < 3; i++ {
		select {
		case index := <-submitted:
			if index != i {
				t.Fatalf("submission order=%d want=%d", index, i)
			}
		case <-ctx.Done():
			t.Fatal("confirmation blocked remaining submissions")
		}
	}
	close(confirmGate)
	select {
	case stats := <-finished:
		if stats.PeakAwaitingObservation < 2 {
			t.Fatalf("accepted backlog was not recorded: %+v", stats)
		}
	case <-ctx.Done():
		t.Fatal("paced workers did not drain")
	}
	for i, result := range results {
		if result.OfferedAt == nil || result.ScheduledAt == nil || result.QueueDelayMs == nil {
			t.Fatalf("missing offer/queue metadata at %d", i)
		}
	}
}

func TestPacedDeadlineDoesNotSubmitUnOfferedWork(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	var submissions atomic.Int64
	stats := runPacedTransactions(ctx, options{concurrency: 1, observers: 1, offeredRate: 32}, time.Now(), make([]transactionResult, 4),
		func(int) (time.Time, bool) { submissions.Add(1); return time.Now(), false },
		func(int, time.Time) { t.Error("unexpected observation") })
	if submissions.Load() != 0 || stats.PeakAwaitingSubmission != 0 {
		t.Fatal("cancelled scheduler submitted work")
	}
}

func TestPacedUnknownSubmissionIsNotObservedOrRetried(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	var submits, observes atomic.Int64
	results := make([]transactionResult, 3)
	runPacedTransactions(ctx, options{concurrency: 1, observers: 1, offeredRate: 256}, time.Now(), results,
		func(i int) (time.Time, bool) { submits.Add(1); return time.Now(), i != 1 },
		func(i int, _ time.Time) {
			if i == 1 {
				t.Error("unknown result was observed as accepted")
			}
			observes.Add(1)
		})
	if submits.Load() != 3 || observes.Load() != 2 {
		t.Fatalf("unexpected retries/observations: submitted=%d observed=%d", submits.Load(), observes.Load())
	}
}

func TestInterarrivalRateAndUnverifiedAcceptanceStaySeparate(t *testing.T) {
	at := time.Unix(100, 0)
	events := []time.Time{at.Add(2 * time.Second), at, at.Add(time.Second)}
	seconds, rate := eventSpanRate(events)
	if seconds != 2 || rate == nil || *rate != 1 {
		t.Fatalf("wrong interarrival estimate: %v %v", seconds, rate)
	}
	if _, rate := eventSpanRate(events[:1]); rate != nil {
		t.Fatal("one event invented a rate")
	}
	zero := uint32(0)
	s := summarize([]transactionResult{{SubmittedAt: &at, CheckTxCode: &zero, Status: "submission_unknown"}}, 2)
	if s.CheckTxResponses != 1 || s.CheckTxUnverified != 1 || s.CheckTxAccepted != 0 || s.FinalSubmitted != 0 || s.SubmissionUnknown != 1 || s.SteadyStateEffectiveTPS != nil {
		t.Fatalf("unverified response inflated success: %+v", s)
	}
	for _, bad := range []float64{-1, float64(maxTransactions + 1), math.NaN(), math.Inf(1)} {
		o := options{manifest: "m", transactions: "t", concurrency: 1, observers: 1, offeredRate: bad, timeout: time.Second, poll: 100 * time.Millisecond}
		if validateOptions(o) == nil {
			t.Fatalf("invalid offered rate accepted: %v", bad)
		}
	}
	for _, rate := range []float64{1000, 2048} {
		o := options{manifest: "m", transactions: "t", concurrency: 4, observers: 4, offeredRate: rate, timeout: 10 * time.Second, poll: 100 * time.Millisecond}
		if err := validateOptions(o); err != nil {
			t.Fatalf("valid bounded rate %v rejected: %v", rate, err)
		}
	}
}

func TestOfferFinalReportRejectsNonRoundsMode(t *testing.T) {
	if err := validateOptions(options{pqWholeWire: "selected", reportOfferFinal: true}); err == nil || err.Error() != "offer-to-final reporting requires paced rounds" {
		t.Fatalf("PQ selection silently accepted a rounds-only option: %v", err)
	}
	if err := validateOptions(options{senderMode: "rounds", reportOfferFinal: true}); err == nil || err.Error() != "offer-to-final reporting requires paced rounds" {
		t.Fatalf("unpaced rounds silently accepted a paced-only option: %v", err)
	}
}

func TestDispatchRateRequiresPacedRoundsAndBoundedFiniteRate(t *testing.T) {
	base := options{manifest: "m", transactions: "t", concurrency: 1, observers: 1, offeredRate: 1000, timeout: 10 * time.Second, poll: 100 * time.Millisecond}
	for _, rate := range []float64{0, 1, 1000, 2048} {
		o := base
		o.dispatchRate = rate
		if err := validateOptions(o); err != nil {
			t.Fatalf("valid dispatch rate %v rejected: %v", rate, err)
		}
	}
	for _, rate := range []float64{-1, 2049, math.SmallestNonzeroFloat64, math.NaN(), math.Inf(1)} {
		o := base
		o.dispatchRate = rate
		if err := validateOptions(o); err == nil {
			t.Fatalf("invalid dispatch rate %v accepted", rate)
		}
	}
	unpaced := base
	unpaced.offeredRate, unpaced.dispatchRate = 0, 1
	if err := validateOptions(unpaced); err == nil || err.Error() != "dispatch pacing requires paced rounds" {
		t.Fatalf("unpaced dispatch was accepted: %v", err)
	}
	if err := validateOptions(options{pqWholeWire: "selected", dispatchRate: 1}); err == nil || err.Error() != "dispatch pacing requires paced rounds" {
		t.Fatalf("PQ selection silently accepted a rounds-only option: %v", err)
	}
}

func TestDispatchUnstartedSummaryPreservesPlanAndOriginalError(t *testing.T) {
	r := report{Summary: summary{Offered: 3}, SetupErrors: []errorObservation{{Stage: "run", Message: "claim retained", Count: 1}}}
	r.Summary.InclusionBlocks.Interpretation = "original empty-summary interpretation"
	if !preserveUnstartedDispatchPlan(&r, 8) || r.Summary.Input != 8 || r.Summary.NotSubmitted != 8 || r.Summary.Offered != 3 || r.Summary.InclusionBlocks.Interpretation != "original empty-summary interpretation" || len(r.Transactions) != 0 || len(r.SetupErrors) != 1 || r.SetupErrors[0].Message != "claim retained" {
		t.Fatalf("unstarted plan or original error lost: %+v", r)
	}
	withRows := report{Transactions: []transactionResult{{Status: "not_submitted"}}}
	if preserveUnstartedDispatchPlan(&withRows, 8) {
		t.Fatal("existing result rows were replaced by an aggregate")
	}
	empty := report{Summary: summary{Input: 7}}
	if preserveUnstartedDispatchPlan(&empty, 0) || empty.Summary.Input != 7 {
		t.Fatal("unknown plan changed the summary")
	}
}
