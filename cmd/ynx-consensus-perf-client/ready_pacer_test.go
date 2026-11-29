package main

import (
	"context"
	"math"
	"testing"
	"time"
)

func TestReadyPacerRelativeRetainsPreviousSchedule(t *testing.T) {
	start := time.Unix(1802736000, 0)
	for _, mode := range []string{"", "relative"} {
		p, err := newReadyOfferPacer(mode, start, 2*time.Millisecond)
		if err != nil {
			t.Fatal(err)
		}
		for _, delay := range []time.Duration{0, time.Millisecond, time.Second} {
			now := p.target.Add(delay)
			catchup, reset := p.advance(now)
			if catchup || reset || !p.target.Equal(now.Add(2*time.Millisecond)) {
				t.Fatalf("mode %q delay %v changed relative pacing", mode, delay)
			}
		}
	}
}

func TestReadyPacerShortJitterRetainsCadence(t *testing.T) {
	start := time.Unix(1802736000, 0)
	p, err := newReadyOfferPacer("bounded-cadence", start, 10*time.Millisecond)
	if err != nil {
		t.Fatal(err)
	}
	now := start.Add(15 * time.Millisecond)
	catchup, reset := p.advance(now)
	if !catchup || reset || !p.target.Equal(start.Add(10*time.Millisecond)) {
		t.Fatal("short delay did not retain the next due cadence target")
	}
	catchup, reset = p.advance(now)
	if catchup || reset || !p.target.Equal(start.Add(20*time.Millisecond)) {
		t.Fatal("cadence did not return to a future target")
	}
}

func TestReadyPacerLongStallDiscardsMissedSlots(t *testing.T) {
	start := time.Unix(1802736000, 0)
	p, err := newReadyOfferPacer("bounded-cadence", start, 10*time.Millisecond)
	if err != nil {
		t.Fatal(err)
	}
	now := start.Add(time.Second)
	catchup, reset := p.advance(now)
	if catchup || !reset || !p.target.Equal(now.Add(10*time.Millisecond)) || p.catchups != 0 {
		t.Fatal("long stall failed to drop old targets")
	}
	catchup, reset = p.advance(p.target)
	if catchup || reset || !p.target.Equal(now.Add(20*time.Millisecond)) {
		t.Fatal("dropped targets affected the next future schedule")
	}
}

func TestReadyPacerCatchupIsBounded(t *testing.T) {
	start := time.Unix(1802736000, 0)
	p, err := newReadyOfferPacer("bounded-cadence", start, 10*time.Millisecond)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < readyPacingBurstLimit; i++ {
		// Each observation remains less than four intervals late, while
		// continued work keeps the next target overdue.
		now := start.Add(time.Duration(35+10*i) * time.Millisecond)
		catchup, reset := p.advance(now)
		if i < readyPacingBurstLimit-1 {
			if !catchup || reset || p.target.After(now) {
				t.Fatalf("catch-up target %d was not due", i)
			}
		} else if catchup || !reset || !p.target.Equal(now.Add(10*time.Millisecond)) || p.catchups != 0 {
			t.Fatal("catch-up limit did not reanchor in the future")
		}
	}
}

func TestReadyPacerRejectsInvalidModeAndInterval(t *testing.T) {
	max := time.Duration(1<<63 - 1)
	for _, row := range []struct {
		mode     string
		interval time.Duration
	}{
		{"unknown", time.Millisecond},
		{"relative", 0},
		{"relative", -1},
		{"bounded-cadence", max/readyPacingBurstLimit + 1},
	} {
		if _, err := newReadyOfferPacer(row.mode, time.Time{}, row.interval); err == nil {
			t.Fatalf("accepted invalid mode %q interval %v", row.mode, row.interval)
		}
	}
	if _, err := newReadyOfferPacer("bounded-cadence", time.Time{}, max/readyPacingBurstLimit); err != nil {
		t.Fatalf("rejected largest non-overflowing interval: %v", err)
	}
}

func TestReadyCadenceIntervalRateBoundaries(t *testing.T) {
	for _, row := range []struct {
		name string
		rate float64
	}{
		{"nan", math.NaN()},
		{"positive-infinity", math.Inf(1)},
		{"negative-infinity", math.Inf(-1)},
		{"zero", 0},
		{"negative-zero", math.Copysign(0, -1)},
		{"negative", -1},
		{"smallest-positive", math.SmallestNonzeroFloat64},
		{"above-plan-bound", float64(maxTransactions + 1)},
		{"sub-nanosecond-interval", math.MaxFloat64},
	} {
		t.Run(row.name, func(t *testing.T) {
			if _, err := readyCadenceInterval(row.rate); err == nil {
				t.Fatalf("accepted invalid rate %v", row.rate)
			}
		})
	}
	interval, err := readyCadenceInterval(1000)
	if err != nil || interval != time.Millisecond {
		t.Fatalf("1000/s: interval=%v error=%v", interval, err)
	}
}

func TestReadyPoolDirectCallRejectsCadenceAbovePlanBound(t *testing.T) {
	o := options{pacingMode: "bounded-cadence", offeredRate: float64(maxTransactions + 1)}
	_, err := runReadySenderPool(context.Background(), o, nil, nil, nil, nil, nil)
	if err == nil || err.Error() != "bounded cadence rate outside finite plan bound" {
		t.Fatalf("direct pool call accepted out-of-bound rate: %v", err)
	}
}

func TestReadyPacingWaitRejectsCancelledContext(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	for _, target := range []time.Time{time.Now().Add(-time.Second), time.Now().Add(time.Hour)} {
		if waitUntil(ctx, target) {
			t.Fatal("cancelled context permitted a pacing target")
		}
	}
}

func TestReadyPacingWaitStopsOnCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	started, result := make(chan struct{}), make(chan bool, 1)
	go func() {
		close(started)
		result <- waitUntil(ctx, time.Now().Add(time.Hour))
	}()
	<-started
	cancel()
	select {
	case allowed := <-result:
		if allowed {
			t.Fatal("cancelled wait permitted a pacing target")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("pacing wait failed to retire after cancellation")
	}
}

func TestReadyPacingOptionsRejectIncompatibleModes(t *testing.T) {
	classic := options{manifest: "manifest", transactions: "transactions", output: "output",
		senderMode: "ready-pool", pacingMode: "bounded-cadence", rounds: 2,
		concurrency: 1, observers: 1, offeredRate: 1000, timeout: 20 * time.Second, poll: 100 * time.Millisecond}
	if err := validateOptions(classic); err != nil {
		t.Fatalf("valid bounded ready-pool: %v", err)
	}
	nonReady := classic
	nonReady.senderMode = "rounds"
	if err := validateOptions(nonReady); err == nil || err.Error() != "bounded cadence requires classic ready-pool mode" {
		t.Fatalf("non-ready bounded mode: %v", err)
	}
	unknown := classic
	unknown.pacingMode = "unknown"
	if err := validateOptions(unknown); err == nil || err.Error() != "unsupported ready pacing mode" {
		t.Fatalf("unknown mode: %v", err)
	}
	// These are only option strings: no wire, signer, network, or verifier is run.
	pq := options{pqGateway: "http://127.0.0.1:1", pqWholeWire: "wire", output: "output", timeout: time.Second}
	if err := validateOptions(pq); err != nil {
		t.Fatalf("valid default PQ options: %v", err)
	}
	pq.pacingMode = "bounded-cadence"
	if err := validateOptions(pq); err == nil || err.Error() != "bounded cadence requires classic ready-pool mode" {
		t.Fatalf("PQ bounded mode: %v", err)
	}
}
