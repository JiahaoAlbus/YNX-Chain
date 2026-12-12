package ownednode

import (
	"context"
	"errors"
)

// One original Start owns every unlocked preflight wait. Stop and Close cancel
// and join this exact attempt; they cannot return success just because the main
// process has not yet been adopted. This context only shortens the original
// operation and never renews a Source window or supplies a new approval.
type nodeStartAttempt struct {
	context       context.Context
	cancel        context.CancelFunc
	done          chan struct{}
	mainAttempted bool
	stopErr       error
}

func awaitNodeStart(ctx context.Context, starting *nodeStartAttempt) error {
	select {
	case <-starting.done:
		return starting.stopErr
	case <-ctx.Done():
		return ctx.Err() // Same attempt, lock and physical cleanup remain held.
	}
}

// Caller holds m.mu. Completion is published only after logs/capture cleanup,
// so a concurrent Close cannot release the directory while Start still uses it.
func (m *Manager) finishStartAttemptLocked(starting *nodeStartAttempt, capture *runtimeCapture, logs *runLogs, adopted bool, result error) error {
	cancelled := starting.context.Err()
	starting.cancel()
	defer func() {
		if m.starting == starting {
			m.starting = nil
		}
		close(starting.done)
	}()
	if adopted {
		return result // Actual running child's sole Wait owns its logs/capture.
	}
	knownCancellation := cancelled != nil && (errors.Is(result, cancelled) || m.closed && errors.Is(result, ErrClosed))
	if !knownCancellation || starting.mainAttempted {
		if logs != nil {
			logs.close()
		}
		starting.stopErr = result
		return result
	}
	// No main exec was attempted. Only intact original owned files may be
	// sealed/removed; replacement, failed persistence or partial capture retains
	// reconcile_required and its first cause. No uncertain run is auto-replayed.
	var cleanup error
	if logs != nil {
		cleanup = m.finishRunLogs(logs)
	}
	if capture != nil {
		cleanup = errors.Join(cleanup, m.cleanupRuntime(capture))
	}
	if cleanup != nil {
		starting.stopErr = m.reconcile(cleanup)
		return errors.Join(result, starting.stopErr)
	}
	m.state.Stage = "stopped"
	m.state.Generation++
	m.state.LastExit = "original start cancelled before main exec: " + cancelled.Error()
	if err := m.save(); err != nil {
		starting.stopErr = m.reconcile(err)
		return errors.Join(result, starting.stopErr)
	}
	return cancelled
}
