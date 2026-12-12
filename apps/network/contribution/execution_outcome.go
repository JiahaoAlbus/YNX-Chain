package contribution

import (
	"context"
	"errors"
)

var errExecutionUnknown = errors.New("UNKNOWN: no original live execution completion; lookup only")

// Completion errors belong to an actual operation in this process. The map is
// bounded by the existing journal's maxRecords, holds no context/input/cancel
// closure and is never persisted, reconstructed from error text or treated as
// consent. Cold/duplicate claims remain historical lookup-only.
func (r *Runner) executionOutcomeLocked(job string, err error) {
	if !r.sandbox || r.original != nil {
		return
	}
	if r.executionOutcomes == nil {
		r.executionOutcomes = make(map[string]error)
	}
	r.executionOutcomes[job] = err
}

// waitExecution is the fixed dispatch consumer's same-job completion path.
// Public Wait retains its existing drain/persistence semantics. In particular,
// a failed worker must not be sent to receipt verification with a zero Result,
// replacing its real limit/cancellation cause with INVALID_REPORT.
func (r *Runner) waitExecution(ctx context.Context, job string) error {
	if r == nil || ctx == nil || !validID(job) {
		return ErrInvalid
	}
	r.mu.Lock()
	if !r.sandbox || r.original != nil {
		r.mu.Unlock()
		return ErrDenied
	}
	if err, known := r.executionOutcomes[job]; known {
		r.mu.Unlock()
		return err
	}
	op := r.active
	if op == nil || op.job != job {
		r.mu.Unlock()
		return errExecutionUnknown
	}
	r.mu.Unlock()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-op.done:
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if err, known := r.executionOutcomes[job]; known {
		return err
	}
	return errExecutionUnknown
}
