package main

import (
	"context"
	"sync"
	"sync/atomic"
	"time"
)

type pacedStatistics struct {
	PeakAwaitingSubmission  int64 `json:"peakOfferedAwaitingSubmission"`
	PeakAwaitingObservation int64 `json:"peakAcceptedAwaitingObservationCompletion"`
}

type acceptedObservation struct {
	index   int
	started time.Time
}

func atomicMaximum(target *atomic.Int64, value int64) {
	for previous := target.Load(); value > previous; previous = target.Load() {
		if target.CompareAndSwap(previous, value) {
			return
		}
	}
}

func waitUntil(ctx context.Context, target time.Time) bool {
	if ctx.Err() != nil {
		return false
	}
	remaining := time.Until(target)
	if remaining <= 0 {
		return ctx.Err() == nil
	}
	timer := time.NewTimer(remaining)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return ctx.Err() == nil
	}
}

// Submission and observation have separate bounded worker pools. All queues
// are bounded by maxTransactions input transactions. An unknown submission outcome
// never enters observation as an accepted transaction and is never retried.
func runPacedTransactions(ctx context.Context, o options, started time.Time, results []transactionResult, submit func(int) (time.Time, bool), observe func(int, time.Time)) pacedStatistics {
	return runPacedWorkers(ctx, o, started, results, submit, func(_ int, accepted <-chan acceptedObservation, completed func(int)) {
		for job := range accepted {
			observe(job.index, job.started)
			completed(1)
		}
	})
}

// Each accepted transaction has exactly one observation owner. Grouped workers
// can retain pending work across polls without occupying a worker per transaction.
func runPacedWorkers(ctx context.Context, o options, started time.Time, results []transactionResult, submit func(int) (time.Time, bool), workerLoop func(int, <-chan acceptedObservation, func(int))) pacedStatistics {
	return runPacedWorkersDispatch(ctx, o, started, results, nil, submit, workerLoop)
}

func runPacedWorkersDispatch(ctx context.Context, o options, started time.Time, results []transactionResult, pacer *submitDispatchPacer, submit func(int) (time.Time, bool), workerLoop func(int, <-chan acceptedObservation, func(int))) pacedStatistics {
	jobs := make(chan int, len(results))
	accepted := make([]chan acceptedObservation, o.observers)
	var pendingSubmit, peakSubmit, pendingObserve, peakObserve atomic.Int64
	var submitters, observers sync.WaitGroup
	for worker := 0; worker < o.observers; worker++ {
		// Each index is assigned to exactly one lane by index % observers.
		capacity := len(results) / o.observers
		if worker < len(results)%o.observers {
			capacity++
		}
		accepted[worker] = make(chan acceptedObservation, capacity)
		observers.Add(1)
		go func(worker int) {
			defer observers.Done()
			workerLoop(worker, accepted[worker], func(n int) { pendingObserve.Add(-int64(n)) })
		}(worker)
	}
	for worker := 0; worker < o.concurrency; worker++ {
		submitters.Add(1)
		go func() {
			defer submitters.Done()
			for index := range jobs {
				// Receiving index observes the producer's preceding timestamp write.
				// Capture before submit, which may update the same result.
				offered := results[index].offerMonotonic
				if pacer != nil {
					if _, ok := pacer.acquire(ctx); !ok {
						pendingSubmit.Add(-1)
						continue
					}
				}
				// If the deadline has elapsed but notification is still pending,
				// keep queued work unsubmitted. An already-notified cancellation
				// still reaches submit, which records its original context error.
				// Preemption after this check can still race the callback.
				if deadline, ok := ctx.Deadline(); ok && !time.Now().Before(deadline) && ctx.Err() == nil {
					pendingSubmit.Add(-1)
					continue
				}
				pendingSubmit.Add(-1)
				start, ok := submit(index)
				if !start.IsZero() {
					delay := start.Sub(offered).Seconds() * 1000
					results[index].QueueDelayMs = &delay
				}
				if ok {
					atomicMaximum(&peakObserve, pendingObserve.Add(1))
					accepted[index%o.observers] <- acceptedObservation{index, start}
				}
			}
		}()
	}
	var offerWaiter pacedOfferWaiter
	defer offerWaiter.close()
	// Keep small, stable chunks so the two exported wall-clock pointers for
	// each offered row share an allocation without allocating for every row
	// when cancellation ends a plan early. The monotonic sample stays separate.
	type offerWallTimes struct{ offered, scheduled time.Time }
	const wallTimeChunkSize = 8
	var wallTimes []offerWallTimes
	for index := range results {
		scheduled := started.Add(time.Duration(float64(index) * float64(time.Second) / o.offeredRate))
		if !offerWaiter.wait(ctx, scheduled) {
			break
		}
		offered := time.Now()
		results[index].offerMonotonic = offered
		if index%wallTimeChunkSize == 0 {
			remaining := len(results) - index
			if remaining > wallTimeChunkSize {
				remaining = wallTimeChunkSize
			}
			wallTimes = make([]offerWallTimes, remaining)
		}
		wall := &wallTimes[index%wallTimeChunkSize]
		wall.offered, wall.scheduled = offered.UTC(), scheduled.UTC()
		results[index].OfferedAt, results[index].ScheduledAt = &wall.offered, &wall.scheduled
		atomicMaximum(&peakSubmit, pendingSubmit.Add(1))
		jobs <- index
	}
	close(jobs)
	submitters.Wait()
	for _, queue := range accepted {
		close(queue)
	}
	observers.Wait()
	return pacedStatistics{peakSubmit.Load(), peakObserve.Load()}
}

func eventSpanRate(events []time.Time) (float64, *float64) {
	if len(events) < 2 {
		return 0, nil
	}
	first, last := events[0], events[0]
	for _, event := range events[1:] {
		if event.Before(first) {
			first = event
		}
		if event.After(last) {
			last = event
		}
	}
	seconds := last.Sub(first).Seconds()
	if seconds <= 0 {
		return 0, nil
	}
	rate := float64(len(events)-1) / seconds
	return seconds, &rate
}
