package main

import (
	"context"
	"math"
	"math/big"
	"sort"
	"sync/atomic"
	"testing"
	"time"
)

func TestSubmitDispatchIntervalExactCeilingAndBounds(t *testing.T) {
	for _, test := range []struct {
		rate float64
		want time.Duration
	}{{1, time.Second}, {3, 333333334 * time.Nanosecond}, {2048, 488282 * time.Nanosecond}} {
		got, err := dispatchInterval(test.rate)
		if err != nil || got != test.want {
			t.Fatalf("rate=%g got=%v error=%v want=%v", test.rate, got, err, test.want)
		}
	}
	// Check exact float64 rates close to representational boundaries rather than
	// relying on float division in the assertion itself.
	for _, rate := range []float64{0.1, math.Nextafter(1, 0), math.Nextafter(2048, 0), 1e-9} {
		got, err := dispatchInterval(rate)
		if err != nil {
			t.Fatalf("rate=%g: %v", rate, err)
		}
		exactRate := new(big.Rat).SetFloat64(rate)
		lower := new(big.Rat).Mul(exactRate, new(big.Rat).SetInt64(int64(got)-1))
		upper := new(big.Rat).Mul(exactRate, new(big.Rat).SetInt64(int64(got)))
		second := new(big.Rat).SetInt64(int64(time.Second))
		if lower.Cmp(second) >= 0 || upper.Cmp(second) < 0 {
			t.Fatalf("rate=%g interval=%v is not the exact conservative ceiling", rate, got)
		}
	}
	for _, rate := range []float64{0, -1, math.NaN(), math.Inf(1), math.Inf(-1), math.Nextafter(2048, math.Inf(1)), math.SmallestNonzeroFloat64, 1e-100} {
		if got, err := dispatchInterval(rate); err == nil {
			t.Fatalf("accepted rate=%g interval=%v", rate, got)
		}
	}
	// 1e9 / 2^63 is exactly representable. Its interval is one nanosecond
	// beyond MaxInt64, while the next larger float has a representable interval.
	edge := math.Ldexp(float64(time.Second), -63)
	for _, rate := range []float64{edge, math.Nextafter(edge, 0)} {
		if got, err := dispatchInterval(rate); err == nil {
			t.Fatalf("accepted overflow-boundary rate=%g interval=%v", rate, got)
		}
	}
	if got, err := dispatchInterval(math.Nextafter(edge, math.Inf(1))); err != nil || got <= 0 {
		t.Fatalf("rejected representable boundary interval=%v error=%v", got, err)
	}
}

func TestSubmitDispatchPacerRejectsInvalidInterval(t *testing.T) {
	for _, interval := range []time.Duration{0, -time.Nanosecond} {
		if _, err := newSubmitDispatchPacer(interval); err == nil {
			t.Fatalf("accepted interval %v", interval)
		}
	}
}

func TestSubmitDispatchPacerNoCatchupAfterStall(t *testing.T) {
	const interval = 25 * time.Millisecond
	p, err := newSubmitDispatchPacer(interval)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	first, ok := p.acquire(ctx)
	if !ok {
		t.Fatal("first permit was not issued")
	}
	// The next caller arrives after several intervals; that idle time does not
	// give it any permits beyond the one it is about to receive.
	if !waitDispatchTestUntil(ctx, first.Add(4*interval)) {
		t.Fatal("timed out while simulating a delayed caller")
	}
	second, ok := p.acquire(ctx)
	if !ok {
		t.Fatal("second permit was not issued")
	}
	third, ok := p.acquire(ctx)
	if !ok {
		t.Fatal("third permit was not issued")
	}
	if delta := third.Sub(second); delta < interval {
		t.Fatalf("delayed caller accumulated permits: gap=%v interval=%v", delta, interval)
	}
}

func TestSubmitDispatchPacerConcurrentWorkersAndCancellation(t *testing.T) {
	const interval = 15 * time.Millisecond
	p, err := newSubmitDispatchPacer(interval)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	const workers = 4
	started := make(chan struct{})
	issued := make(chan time.Time, workers)
	for range workers {
		go func() {
			<-started
			at, ok := p.acquire(ctx)
			if !ok {
				issued <- time.Time{}
				return
			}
			issued <- at
		}()
	}
	close(started)
	times := make([]time.Time, 0, workers)
	for range workers {
		select {
		case at := <-issued:
			if at.IsZero() {
				t.Fatal("worker did not receive a permit")
			}
			times = append(times, at)
		case <-ctx.Done():
			t.Fatal("workers did not retire")
		}
	}
	sort.Slice(times, func(i, j int) bool { return times[i].Before(times[j]) })
	for i := 1; i < len(times); i++ {
		if delta := times[i].Sub(times[i-1]); delta < interval {
			t.Fatalf("permit gap %v below interval %v", delta, interval)
		}
	}
	canceled, stop := context.WithCancel(context.Background())
	stop()
	if _, ok := p.acquire(canceled); ok {
		t.Fatal("pre-canceled context received a permit")
	}
}

func TestSubmitDispatchPacerCancellationWhileGateBusy(t *testing.T) {
	p, err := newSubmitDispatchPacer(5 * time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := p.acquire(context.Background()); !ok {
		t.Fatal("initial permit was not issued")
	}
	last := p.last
	ctx, cancel := context.WithCancel(context.Background())
	firstDone := make(chan bool, 1)
	go func() { _, ok := p.acquire(ctx); firstDone <- ok }()
	deadline, stop := context.WithTimeout(context.Background(), 2*time.Second)
	defer stop()
	defer cancel()
	// Observe that the first waiter holds the gate while it waits for its slot.
	for len(p.gate) != 0 {
		select {
		case <-deadline.Done():
			t.Fatal("first waiter never held the gate")
		case <-time.After(time.Millisecond):
		}
	}
	secondCtx, stopSecond := context.WithCancel(context.Background())
	secondDone := make(chan bool, 1)
	go func() { _, ok := p.acquire(secondCtx); secondDone <- ok }()
	stopSecond()
	select {
	case ok := <-secondDone:
		if ok {
			t.Fatal("gate waiter received a canceled permit")
		}
	case <-deadline.Done():
		t.Fatal("gate waiter did not respond to cancellation")
	}
	cancel()
	select {
	case ok := <-firstDone:
		if ok {
			t.Fatal("slot waiter received a canceled permit")
		}
	case <-deadline.Done():
		t.Fatal("slot waiter did not retire")
	}
	if !p.last.Equal(last) {
		t.Fatal("canceled wait advanced the previous permit time")
	}
}

// delayedDeadlineContext models a deadline observed as elapsed before the
// context's cancellation notification has become visible to the caller.
type delayedDeadlineContext struct {
	context.Context
	deadline time.Time
}

func (c delayedDeadlineContext) Deadline() (time.Time, bool) { return c.deadline, true }

func TestSubmitDispatchPacerRejectsElapsedDeadlineBeforeNotification(t *testing.T) {
	now := time.Now()
	for _, test := range []struct {
		name     string
		deadline time.Time
		wantOpen bool
	}{
		{"before", now.Add(time.Nanosecond), true},
		{"equal", now, false},
		{"after", now.Add(-time.Nanosecond), false},
	} {
		if got := dispatchBeforeDeadline(now, test.deadline, true); got != test.wantOpen {
			t.Fatalf("%s: context open=%v, want %v", test.name, got, test.wantOpen)
		}
	}
	p, err := newSubmitDispatchPacer(time.Nanosecond)
	if err != nil {
		t.Fatal(err)
	}
	ctx := delayedDeadlineContext{Context: context.Background(), deadline: time.Now().Add(-time.Second)}
	if _, ok := p.acquire(ctx); ok || !p.last.IsZero() {
		t.Fatal("issued a permit after the observed deadline")
	}
}

// deadlineBarrierContext delays the second deadline read across the deadline
// without delivering a cancellation notification. This verifies that the
// recorded clock sample is taken after potentially delayed context methods.
type deadlineBarrierContext struct {
	context.Context
	deadline time.Time
	reads    atomic.Int32
	entered  chan struct{}
	release  chan struct{}
}

func (c *deadlineBarrierContext) Deadline() (time.Time, bool) {
	if c.reads.Add(1) == 2 {
		close(c.entered)
		<-c.release
	}
	return c.deadline, true
}

func TestSubmitDispatchPacerSamplesAfterDelayedDeadlineRead(t *testing.T) {
	p, err := newSubmitDispatchPacer(time.Nanosecond)
	if err != nil {
		t.Fatal(err)
	}
	ctx := &deadlineBarrierContext{
		Context: context.Background(), deadline: time.Now().Add(500 * time.Millisecond),
		entered: make(chan struct{}), release: make(chan struct{}),
	}
	done := make(chan bool, 1)
	go func() { _, ok := p.acquire(ctx); done <- ok }()
	guard, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	released := false
	defer func() {
		if !released {
			close(ctx.release)
		}
	}()
	select {
	case <-ctx.entered:
	case <-guard.Done():
		t.Fatal("final deadline read did not reach the barrier")
	}
	if !waitDispatchTestUntil(guard, ctx.deadline.Add(time.Millisecond)) {
		t.Fatal("deadline barrier wait timed out")
	}
	close(ctx.release)
	released = true
	select {
	case ok := <-done:
		if ok || !p.last.IsZero() {
			t.Fatal("issued a permit using a timestamp from before the delayed deadline read")
		}
	case <-guard.Done():
		t.Fatal("deadline barrier worker did not retire")
	}
}

func TestSubmitDispatchPacerRejectsCancellationDuringDeadlineRead(t *testing.T) {
	p, err := newSubmitDispatchPacer(time.Nanosecond)
	if err != nil {
		t.Fatal(err)
	}
	base, cancel := context.WithCancel(context.Background())
	defer cancel()
	ctx := &deadlineBarrierContext{
		Context: base, deadline: time.Now().Add(5 * time.Second),
		entered: make(chan struct{}), release: make(chan struct{}),
	}
	done := make(chan bool, 1)
	go func() { _, ok := p.acquire(ctx); done <- ok }()
	guard, stop := context.WithTimeout(context.Background(), 3*time.Second)
	defer stop()
	released := false
	defer func() {
		if !released {
			close(ctx.release)
		}
	}()
	select {
	case <-ctx.entered:
	case <-guard.Done():
		t.Fatal("final deadline read did not reach the barrier")
	}
	cancel()
	close(ctx.release)
	released = true
	select {
	case ok := <-done:
		if ok || !p.last.IsZero() {
			t.Fatal("issued a permit after cancellation during the deadline read")
		}
	case <-guard.Done():
		t.Fatal("cancellation barrier worker did not retire")
	}
}

// waitStartContext exposes when acquire enters the timer select, allowing the
// cancellation case to be exercised without guessing from a sleep duration.
type waitStartContext struct {
	context.Context
	reads   atomic.Int32
	waiting chan struct{}
}

func (c *waitStartContext) Done() <-chan struct{} {
	if c.reads.Add(1) == 2 {
		close(c.waiting)
	}
	return c.Context.Done()
}

func TestSubmitDispatchPacerDiscardsCanceledTimerAndReusesFreshTick(t *testing.T) {
	p, err := newSubmitDispatchPacer(50 * time.Millisecond)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if _, ok := p.acquire(context.Background()); !ok {
			t.Fatal("initial eligibility was not recorded")
		}
	}
	oldTimer := p.timer
	if oldTimer == nil {
		t.Fatal("consumed tick was not retained")
	}
	// No other goroutine holds gate while this fixture prepares a long wait.
	p.interval = 5 * time.Second
	base, cancel := context.WithCancel(context.Background())
	ctx := &waitStartContext{Context: base, waiting: make(chan struct{})}
	done := make(chan bool, 1)
	go func() { _, ok := p.acquire(ctx); done <- ok }()
	guard, stop := context.WithTimeout(context.Background(), 3*time.Second)
	defer stop()
	defer cancel()
	select {
	case <-ctx.waiting:
	case <-guard.Done():
		t.Fatal("worker did not enter timer wait")
	}
	cancel()
	select {
	case ok := <-done:
		if ok || p.timer != nil {
			t.Fatal("canceled timer wait retained a timer or granted eligibility")
		}
	case <-guard.Done():
		t.Fatal("canceled timer wait did not retire")
	}
	p.interval = 50 * time.Millisecond
	p.last = time.Now()
	if _, ok := p.acquire(context.Background()); !ok || p.timer == nil || p.timer == oldTimer {
		t.Fatal("subsequent context did not allocate a fresh timer")
	}
	fresh := p.timer
	if _, ok := p.acquire(context.Background()); !ok || p.timer != fresh {
		t.Fatal("a subsequently consumed fresh timer was not reused")
	}
}

func TestSubmitDispatchPacerDiscardsConsumedTickOnFinalCancellation(t *testing.T) {
	p, err := newSubmitDispatchPacer(50 * time.Millisecond)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if _, ok := p.acquire(context.Background()); !ok {
			t.Fatal("initial eligibility was not recorded")
		}
	}
	if p.timer == nil {
		t.Fatal("consumed tick was not retained")
	}
	base, cancel := context.WithCancel(context.Background())
	ctx := &deadlineBarrierContext{
		Context: base, deadline: time.Now().Add(5 * time.Second),
		entered: make(chan struct{}), release: make(chan struct{}),
	}
	done := make(chan bool, 1)
	go func() { _, ok := p.acquire(ctx); done <- ok }()
	guard, stop := context.WithTimeout(context.Background(), 3*time.Second)
	defer stop()
	defer cancel()
	released := false
	defer func() {
		if !released {
			close(ctx.release)
		}
	}()
	select {
	case <-ctx.entered:
	case <-guard.Done():
		t.Fatal("final context check did not reach the barrier")
	}
	cancel()
	close(ctx.release)
	released = true
	select {
	case ok := <-done:
		if ok || p.timer != nil {
			t.Fatal("cancellation at final check retained a timer or granted eligibility")
		}
	case <-guard.Done():
		t.Fatal("final-check cancellation did not retire")
	}
}

type timerSelectBarrierContext struct {
	context.Context
	reads   atomic.Int32
	entered chan struct{}
	release chan struct{}
}

func (c *timerSelectBarrierContext) Done() <-chan struct{} {
	if c.reads.Add(1) == 2 {
		close(c.entered)
		<-c.release
	}
	return c.Context.Done()
}

func TestSubmitDispatchPacerDoesNotReuseTickAfterCancelAndElapsedTimerDeadline(t *testing.T) {
	for attempt := 0; attempt < 3; attempt++ {
		p, err := newSubmitDispatchPacer(15 * time.Millisecond)
		if err != nil {
			t.Fatal(err)
		}
		if _, ok := p.acquire(context.Background()); !ok {
			t.Fatal("initial eligibility was not recorded")
		}
		target := p.last.Add(2 * p.interval)
		base, cancel := context.WithCancel(context.Background())
		ctx := &timerSelectBarrierContext{Context: base, entered: make(chan struct{}), release: make(chan struct{})}
		done := make(chan bool, 1)
		go func() { _, ok := p.acquire(ctx); done <- ok }()
		guard, stop := context.WithTimeout(context.Background(), 3*time.Second)
		select {
		case <-ctx.entered:
		case <-guard.Done():
			cancel()
			close(ctx.release)
			stop()
			t.Fatal("worker did not enter timer select")
		}
		cancel()
		if !waitDispatchTestUntil(guard, target) {
			close(ctx.release)
			stop()
			t.Fatal("timer did not reach the ready boundary")
		}
		close(ctx.release)
		select {
		case ok := <-done:
			if ok || p.timer != nil {
				stop()
				t.Fatal("cancellation after the timer deadline retained a timer")
			}
		case <-guard.Done():
			stop()
			t.Fatal("worker did not retire")
		}
		p.last = time.Now()
		before := p.last
		at, ok := p.acquire(context.Background())
		stop()
		if !ok || p.timer == nil || at.Sub(before) < p.interval {
			t.Fatal("subsequent context consumed a stale tick")
		}
	}
}

func waitDispatchTestUntil(ctx context.Context, target time.Time) bool {
	timer := time.NewTimer(time.Until(target))
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

// BenchmarkSubmitDispatchPacerWait measures an in-process eligibility wait;
// it does not submit a transaction or measure network throughput.
func BenchmarkSubmitDispatchPacerWait(b *testing.B) {
	p, err := newSubmitDispatchPacer(2 * time.Millisecond)
	if err != nil {
		b.Fatal(err)
	}
	ctx := context.Background()
	if _, ok := p.acquire(ctx); !ok {
		b.Fatal("initial eligibility was not recorded")
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if time.Until(p.last.Add(p.interval)) <= 0 {
			b.Fatal("benchmark missed the intended positive-wait path")
		}
		if _, ok := p.acquire(ctx); !ok {
			b.Fatal("eligibility wait failed")
		}
	}
}
