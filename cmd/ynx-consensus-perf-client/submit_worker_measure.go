package main

import (
	"math"
	"sync"
	"time"
)

// submitWorkerCollector is opt-in and belongs to one bounded ordinary-round plan.
// Its rows describe callback occupancy, not packet transmission or finality.
type submitWorkerCollector struct {
	mu      sync.Mutex
	slots   []submitWorkerSlot
	invalid bool
	sealed  bool
}

type submitWorkerSlot struct {
	mu       sync.Mutex
	called   bool
	finished bool
	invalid  bool
	started  bool
	accepted bool
	response bool
	unknown  bool
	busyNs   int64
}

// The caller supplies a post-join snapshot. Submitted means that the original
// result recorded a submission start; it does not prove bytes reached a node.
type submitWorkerRow struct {
	Offered   bool
	Submitted bool
}

type submitWorkerReport struct {
	Planned                     int      `json:"planned"`
	Offered                     int      `json:"offered"`
	Unoffered                   int      `json:"unoffered"`
	OfferedWithoutCallback      int      `json:"offeredWithoutCallback"`
	Callbacks                   int      `json:"callbacks"`
	CallbacksWithoutStart       int      `json:"callbacksWithoutStart"`
	Submitted                   int      `json:"submitted"`
	Measured                    int      `json:"measured"`
	CheckTxResults              int      `json:"checkTxResults"`
	UnknownWithCheckTxResult    int      `json:"unknownWithCheckTxResult"`
	UnknownWithoutCheckTxResult int      `json:"unknownWithoutCheckTxResult"`
	AcceptedByCallback          int      `json:"acceptedByCallback"`
	InFlight                    int      `json:"inFlight"`
	Missing                     int      `json:"missing"`
	Invalid                     bool     `json:"invalid"`
	AttemptSamplesComplete      bool     `json:"attemptSamplesComplete"`
	CallbackTotalNs             *int64   `json:"callbackTotalNs"`
	CallbackMeanNs              *float64 `json:"callbackMeanNs"`
	Interpretation              string   `json:"interpretation"`
}

func newSubmitWorkerCollector(n int) *submitWorkerCollector {
	if n < 0 {
		return &submitWorkerCollector{invalid: true}
	}
	return &submitWorkerCollector{slots: make([]submitWorkerSlot, n)}
}

// measure invokes submit at most once for a valid slot. Duplicate, invalid or
// post-report calls are not dispatched. The classifier runs after the callback
// returns and must only inspect that callback's result while the slot is owned.
func (c *submitWorkerCollector) measure(index int, submit func() (time.Time, bool), classify func() (response, unknown bool)) (time.Time, bool) {
	if c == nil {
		return time.Time{}, false
	}
	c.mu.Lock()
	if c.sealed || index < 0 || index >= len(c.slots) || submit == nil || classify == nil {
		c.invalid = true
		c.mu.Unlock()
		return time.Time{}, false
	}
	slot := &c.slots[index]
	slot.mu.Lock()
	if slot.called {
		slot.invalid = true
		slot.mu.Unlock()
		c.mu.Unlock()
		return time.Time{}, false
	}
	slot.called = true
	slot.mu.Unlock()
	c.mu.Unlock()

	finished := false
	defer func() {
		if !finished {
			slot.mu.Lock()
			slot.invalid = true
			slot.finished = true
			slot.mu.Unlock()
		}
	}()
	begin := time.Now()
	start, accepted := submit()
	busy := time.Since(begin)
	response, unknown := classify()
	slot.mu.Lock()
	slot.started = !start.IsZero()
	slot.accepted = accepted
	slot.response = response
	slot.unknown = unknown
	slot.busyNs = int64(busy)
	// A started callback without a response must stay UNKNOWN. A response
	// itself never implies acceptance, and an accepted callback needs a bound
	// response; a non-started callback cannot report a response or acceptance.
	if busy < 0 || (!slot.started && (accepted || response || unknown)) ||
		(slot.started && !response && !unknown) || (accepted && (!response || unknown)) {
		slot.invalid = true
	}
	slot.finished = true
	slot.mu.Unlock()
	finished = true
	return start, accepted
}

// report seals the collector against later invocations and snapshots rows.
// A live callback, missing row, inconsistency or overflow withholds the mean.
// Call only after worker join when a complete report is required.
func (c *submitWorkerCollector) report(rows []submitWorkerRow) submitWorkerReport {
	r := submitWorkerReport{Interpretation: "Callback wall time includes local work and preemption but excludes prior queue, permit and collector-lock waits. A CheckTx result is a parsed RPC result, not proof of network delivery or finality. UNKNOWN attempts remain in the mean. Attempt sample completeness covers returned submitted callbacks only; offered or planned rows may remain unsubmitted. No mean is emitted for incomplete or inconsistent samples."}
	if c == nil {
		r.Invalid = true
		return r
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.sealed = true
	r.Planned = len(c.slots)
	r.Invalid = c.invalid || len(rows) != len(c.slots)
	var total int64
	for i := range c.slots {
		slot := &c.slots[i]
		slot.mu.Lock()
		if i >= len(rows) {
			r.Missing++
			slot.mu.Unlock()
			continue
		}
		row := rows[i]
		if row.Offered {
			r.Offered++
		} else {
			r.Unoffered++
		}
		if row.Submitted {
			r.Submitted++
		}
		if slot.invalid || (row.Submitted && !row.Offered) {
			r.Invalid = true
		}
		if !slot.called {
			if row.Offered {
				r.OfferedWithoutCallback++
			}
			if row.Submitted {
				r.Missing++
				r.Invalid = true
			}
			slot.mu.Unlock()
			continue
		}
		r.Callbacks++
		if !slot.finished {
			r.InFlight++
			r.Missing++
			slot.mu.Unlock()
			continue
		}
		// A panic or duplicate prevents us from treating the slot's default
		// zero values as proof that no submission was started.
		if slot.invalid {
			r.Missing++
			slot.mu.Unlock()
			continue
		}
		if !row.Offered || row.Submitted != slot.started {
			r.Invalid = true
		}
		if !slot.started {
			r.CallbacksWithoutStart++
			slot.mu.Unlock()
			continue
		}
		if slot.response {
			r.CheckTxResults++
		}
		if slot.unknown && slot.response {
			r.UnknownWithCheckTxResult++
		} else if slot.unknown {
			r.UnknownWithoutCheckTxResult++
		}
		if slot.accepted {
			r.AcceptedByCallback++
		}
		if slot.busyNs < 0 || total > math.MaxInt64-slot.busyNs {
			r.Invalid = true
		} else {
			total += slot.busyNs
			r.Measured++
		}
		slot.mu.Unlock()
	}
	if r.Measured != r.Submitted {
		r.Invalid = true
	}
	r.AttemptSamplesComplete = !r.Invalid && r.Missing == 0 && r.InFlight == 0
	if r.AttemptSamplesComplete && r.Measured > 0 {
		r.CallbackTotalNs = &total
		mean := float64(total) / float64(r.Measured)
		r.CallbackMeanNs = &mean
	}
	return r
}
