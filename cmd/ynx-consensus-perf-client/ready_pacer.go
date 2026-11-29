package main

import (
	"errors"
	"math"
	"time"
)

const readyPacingBurstLimit = 4

func readyCadenceInterval(rate float64) (time.Duration, error) {
	if math.IsNaN(rate) || math.IsInf(rate, 0) || rate <= 0 || rate > maxTransactions {
		return 0, errors.New("bounded cadence rate outside finite plan bound")
	}
	ns := float64(time.Second) / rate
	if ns < 1 || ns >= float64(math.MaxInt64/readyPacingBurstLimit) {
		return 0, errors.New("bounded cadence interval outside duration bound")
	}
	return time.Duration(ns), nil
}

func normalizeReadyPacingMode(mode string) (string, error) {
	switch mode {
	case "", "relative":
		return "relative", nil
	case "bounded-cadence":
		return mode, nil
	default:
		return "", errors.New("unsupported ready pacing mode")
	}
}

// Bounded cadence catches up at most three immediately due targets after an
// offer. Longer stalls discard missed slots; they never replay transactions.
type readyOfferPacer struct {
	mode     string
	interval time.Duration
	target   time.Time
	catchups int
}

func newReadyOfferPacer(mode string, start time.Time, interval time.Duration) (*readyOfferPacer, error) {
	mode, err := normalizeReadyPacingMode(mode)
	if err != nil {
		return nil, err
	}
	if interval <= 0 {
		return nil, errors.New("positive ready pacing interval required")
	}
	if mode == "bounded-cadence" && interval > time.Duration(1<<63-1)/readyPacingBurstLimit {
		return nil, errors.New("bounded cadence interval overflow")
	}
	return &readyOfferPacer{mode: mode, target: start, interval: interval}, nil
}

func (p *readyOfferPacer) advance(now time.Time) (catchup, reset bool) {
	if p.mode == "relative" {
		p.target = now.Add(p.interval)
		return false, false
	}
	next := p.target.Add(p.interval)
	if !next.After(now) {
		if now.Sub(p.target) >= readyPacingBurstLimit*p.interval || p.catchups >= readyPacingBurstLimit-1 {
			p.target, p.catchups = now.Add(p.interval), 0
			return false, true
		}
		p.target = next
		p.catchups++
		return true, false
	}
	p.target, p.catchups = next, 0
	return false, false
}
