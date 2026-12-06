package main

import (
	"encoding/json"
	"math"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestSubmitWorkerCollectorCountsAndUnknown(t *testing.T) {
	c := newSubmitWorkerCollector(7)
	cases := []struct {
		started, accepted, response, unknown bool
	}{
		{true, true, true, false},
		{true, false, true, false},
		{true, false, true, true},
		{true, false, false, true},
		{false, false, false, false},
	}
	for i, tc := range cases {
		calls, classified := 0, 0
		var submitSpan, classifySpan time.Duration
		var classifyStarted time.Time
		outerStarted := time.Now()
		start, accepted := c.measure(i, func() (time.Time, bool) {
			calls++
			if i == 0 {
				began := time.Now()
				time.Sleep(time.Millisecond)
				submitSpan = time.Since(began)
			}
			if tc.started {
				return time.Now(), tc.accepted
			}
			return time.Time{}, tc.accepted
		}, func() (bool, bool) {
			classified++
			if i == 0 {
				began := time.Now()
				classifyStarted = began
				time.Sleep(time.Millisecond)
				classifySpan = time.Since(began)
			}
			return tc.response, tc.unknown
		})
		outerSpan := time.Since(outerStarted)
		if calls != 1 || classified != 1 || start.IsZero() == tc.started || accepted != tc.accepted {
			t.Fatalf("callback %d altered: calls=%d classified=%d start=%v accepted=%v", i, calls, classified, start, accepted)
		}
		if i == 0 {
			measured := time.Duration(c.slots[i].busyNs)
			if measured < submitSpan || measured > classifyStarted.Sub(outerStarted) || outerSpan-measured < classifySpan {
				t.Fatalf("callback span was not isolated: measured=%s submit=%s classify=%s outer=%s", measured, submitSpan, classifySpan, outerSpan)
			}
		}
	}
	rows := []submitWorkerRow{
		{true, true}, {true, true}, {true, true}, {true, true},
		{true, false}, {true, false}, {false, false},
	}
	r := c.report(rows)
	if !r.AttemptSamplesComplete || r.Invalid || r.Planned != 7 || r.Offered != 6 || r.Unoffered != 1 || r.OfferedWithoutCallback != 1 ||
		r.Callbacks != 5 || r.CallbacksWithoutStart != 1 || r.Submitted != 4 || r.Measured != 4 || r.CheckTxResults != 3 ||
		r.UnknownWithCheckTxResult != 1 || r.UnknownWithoutCheckTxResult != 1 || r.AcceptedByCallback != 1 ||
		r.Missing != 0 || r.InFlight != 0 || r.CallbackTotalNs == nil || r.CallbackMeanNs == nil || *r.CallbackMeanNs != float64(*r.CallbackTotalNs)/4 {
		t.Fatalf("counts or UNKNOWN denominator changed: %+v", r)
	}
	encoded, err := json.Marshal(r)
	if err != nil || !strings.Contains(string(encoded), `"unknownWithoutCheckTxResult":1`) {
		t.Fatalf("report JSON: %s %v", encoded, err)
	}
}

func TestSubmitWorkerCollectorRejectsDuplicateAndBounds(t *testing.T) {
	c := newSubmitWorkerCollector(1)
	var calls atomic.Int32
	submit := func() (time.Time, bool) { calls.Add(1); return time.Now(), true }
	classify := func() (bool, bool) { return true, false }
	c.measure(0, submit, classify)
	for _, index := range []int{0, -1, 1} {
		start, accepted := c.measure(index, submit, classify)
		if !start.IsZero() || accepted {
			t.Fatalf("duplicate or out-of-bounds call dispatched: %d", index)
		}
	}
	r := c.report([]submitWorkerRow{{true, true}})
	if calls.Load() != 1 || r.AttemptSamplesComplete || !r.Invalid || r.CallbackMeanNs != nil || r.CallbackTotalNs != nil || r.Missing != 1 {
		t.Fatalf("invalid invocation accepted: calls=%d report=%+v", calls.Load(), r)
	}
}

func TestSubmitWorkerCollectorRejectsMissingAndContradictions(t *testing.T) {
	for _, tc := range []struct {
		name     string
		measure  bool
		started  bool
		accepted bool
		response bool
		unknown  bool
		rows     []submitWorkerRow
	}{
		{"missing_attempt", false, false, false, false, false, []submitWorkerRow{{true, true}}},
		{"started_without_row", true, true, false, false, true, []submitWorkerRow{{true, false}}},
		{"unoffered_started", true, true, true, true, false, []submitWorkerRow{{false, true}}},
		{"no_response_not_unknown", true, true, false, false, false, []submitWorkerRow{{true, true}}},
		{"accepted_unknown", true, true, true, true, true, []submitWorkerRow{{true, true}}},
		{"no_start_response", true, false, false, true, false, []submitWorkerRow{{true, false}}},
		{"missing_row", false, false, false, false, false, nil},
		{"extra_row", false, false, false, false, false, []submitWorkerRow{{}, {}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := newSubmitWorkerCollector(1)
			if tc.measure {
				c.measure(0, func() (time.Time, bool) {
					if tc.started {
						return time.Now(), tc.accepted
					}
					return time.Time{}, tc.accepted
				}, func() (bool, bool) { return tc.response, tc.unknown })
			}
			r := c.report(tc.rows)
			if r.AttemptSamplesComplete || !r.Invalid || r.CallbackMeanNs != nil || r.CallbackTotalNs != nil {
				t.Fatalf("contradiction produced a mean: %+v", r)
			}
		})
	}
}

func TestSubmitWorkerCollectorZeroDurationAndOverflow(t *testing.T) {
	newStarted := func(n int) *submitWorkerCollector {
		c := newSubmitWorkerCollector(n)
		for i := 0; i < n; i++ {
			c.measure(i, func() (time.Time, bool) { return time.Now(), true }, func() (bool, bool) { return true, false })
		}
		return c
	}
	zero := newStarted(1)
	zero.slots[0].busyNs = 0
	r := zero.report([]submitWorkerRow{{true, true}})
	if !r.AttemptSamplesComplete || r.CallbackMeanNs == nil || *r.CallbackMeanNs != 0 || r.CallbackTotalNs == nil || *r.CallbackTotalNs != 0 {
		t.Fatalf("zero measured time became missing: %+v", r)
	}
	overflow := newStarted(2)
	overflow.slots[0].busyNs, overflow.slots[1].busyNs = math.MaxInt64, 1
	r = overflow.report([]submitWorkerRow{{true, true}, {true, true}})
	if r.AttemptSamplesComplete || !r.Invalid || r.CallbackMeanNs != nil || r.CallbackTotalNs != nil {
		t.Fatalf("overflow produced a partial mean: %+v", r)
	}
	negative := newStarted(1)
	negative.slots[0].busyNs = -1
	r = negative.report([]submitWorkerRow{{true, true}})
	if r.AttemptSamplesComplete || !r.Invalid || r.CallbackMeanNs != nil {
		t.Fatalf("negative duration produced a mean: %+v", r)
	}
}

func TestSubmitWorkerCollectorInflightAndSeal(t *testing.T) {
	c := newSubmitWorkerCollector(1)
	entered, release, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		c.measure(0, func() (time.Time, bool) {
			close(entered)
			<-release
			return time.Now(), true
		}, func() (bool, bool) { return true, false })
	}()
	<-entered
	r := c.report([]submitWorkerRow{{true, true}})
	if r.AttemptSamplesComplete || r.CallbackMeanNs != nil || r.InFlight != 1 || r.Missing != 1 {
		close(release)
		<-done
		t.Fatalf("in-flight callback produced complete report: %+v", r)
	}
	close(release)
	<-done
	var calls int
	start, accepted := c.measure(0, func() (time.Time, bool) { calls++; return time.Now(), true }, func() (bool, bool) { return true, false })
	if calls != 0 || !start.IsZero() || accepted {
		t.Fatal("callback ran after report sealed collector")
	}
	r = c.report([]submitWorkerRow{{true, true}})
	if r.AttemptSamplesComplete || !r.Invalid || r.CallbackMeanNs != nil {
		t.Fatalf("late invocation was forgotten: %+v", r)
	}
}

func TestSubmitWorkerCollectorPanicRetainsUnknown(t *testing.T) {
	c := newSubmitWorkerCollector(1)
	func() {
		defer func() {
			if recover() == nil {
				t.Error("callback panic was swallowed")
			}
		}()
		c.measure(0, func() (time.Time, bool) { panic("callback failed") }, func() (bool, bool) { return false, false })
	}()
	r := c.report([]submitWorkerRow{{true, true}})
	if r.AttemptSamplesComplete || !r.Invalid || r.Missing != 1 || r.CallbacksWithoutStart != 0 || r.CallbackMeanNs != nil {
		t.Fatalf("panic was classified as not submitted: %+v", r)
	}
}

func TestSubmitWorkerCollectorEmptyAndInvalidSetup(t *testing.T) {
	empty := newSubmitWorkerCollector(0).report(nil)
	if !empty.AttemptSamplesComplete || empty.Invalid || empty.CallbackMeanNs != nil || empty.CallbackTotalNs != nil {
		t.Fatalf("empty workload invented a mean: %+v", empty)
	}
	negative := newSubmitWorkerCollector(-1).report(nil)
	if negative.AttemptSamplesComplete || !negative.Invalid || negative.CallbackMeanNs != nil {
		t.Fatalf("negative size accepted: %+v", negative)
	}
	c := newSubmitWorkerCollector(1)
	var calls int
	c.measure(0, func() (time.Time, bool) { calls++; return time.Now(), true }, nil)
	r := c.report([]submitWorkerRow{{true, false}})
	if calls != 0 || r.AttemptSamplesComplete || !r.Invalid || r.CallbackMeanNs != nil {
		t.Fatalf("missing classifier dispatched: %+v", r)
	}
}
