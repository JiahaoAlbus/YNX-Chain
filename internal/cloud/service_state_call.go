package cloud

import "context"

// This staged gate covers only explicitly enrolled entry points. It is not a
// proof that every Service borrower is drained and must not release a lease.
func (s *Service) beginStateCall() (func(), error) {
	if s == nil {
		return nil, ErrInvalid
	}
	if s.self != s {
		return nil, ErrOriginalServiceIdentity
	}
	s.stateCallMu.Lock()
	if s.stateCallsRetired {
		s.stateCallMu.Unlock()
		return nil, ErrOriginalPrivateHostUnavailable
	}
	if s.stateCallsDrained == nil {
		s.stateCallsDrained = make(chan struct{})
	}
	s.stateCallsActive++
	s.stateCallMu.Unlock()
	release := func() {
		s.stateCallMu.Lock()
		defer s.stateCallMu.Unlock()
		s.stateCallsActive--
		if s.stateCallsRetired && s.stateCallsActive == 0 && !s.stateCallsDrainClosed {
			close(s.stateCallsDrained)
			s.stateCallsDrainClosed = true
		}
	}
	// The active count retains the owner while its filesystem identity is
	// checked; Retire itself must not wait for this I/O to return.
	if s.stateOwner != nil {
		if err := s.stateOwner.verify(); err != nil {
			release()
			return nil, err
		}
	}
	return release, nil
}

func (s *Service) RetireStateCalls() {
	if s == nil {
		return
	}
	if s.self != s {
		panic(ErrOriginalServiceIdentity)
	}
	s.stateCallMu.Lock()
	defer s.stateCallMu.Unlock()
	if s.stateCallsDrained == nil {
		s.stateCallsDrained = make(chan struct{})
	}
	s.stateCallsRetired = true
	if s.stateCallsActive == 0 && !s.stateCallsDrainClosed {
		close(s.stateCallsDrained)
		s.stateCallsDrainClosed = true
	}
}

func (s *Service) JoinStateCalls(ctx context.Context) error {
	if s == nil {
		return ErrInvalid
	}
	if s.self != s {
		return ErrOriginalServiceIdentity
	}
	if ctx == nil {
		return ErrInvalid
	}
	s.stateCallMu.Lock()
	retired, drained := s.stateCallsRetired, s.stateCallsDrained
	s.stateCallMu.Unlock()
	if !retired || drained == nil {
		return ErrInvalid
	}
	select {
	case <-drained:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (s *Service) enrolledStateCallsDrained() bool {
	if s == nil {
		return true
	}
	if s.self != s {
		return false
	}
	s.stateCallMu.Lock()
	defer s.stateCallMu.Unlock()
	return s.stateCallsRetired && s.stateCallsActive == 0
}

// Close retires this original Service and succeeds only after admitted calls
// and owned AI providers have physically returned. A failed Close retains the
// original Service for a later retry; cancellation alone is not a drain.
func (s *Service) Close() error {
	if s == nil {
		return ErrInvalid
	}
	if s.self != s {
		return ErrOriginalServiceIdentity
	}
	s.RetireStateCalls()
	s.RetireOwnedWorkers()
	if !s.enrolledStateCallsDrained() || !s.ownedAIDrained() {
		return ErrOriginalPrivateHostChildrenRetained
	}
	s.ownerCloseMu.Lock()
	defer s.ownerCloseMu.Unlock()
	if s.stateOwner != nil {
		if err := s.stateOwner.verify(); err != nil {
			return err
		}
		if err := s.stateOwner.Close(); err != nil {
			return err
		}
		s.stateOwner = nil
	}
	return nil
}
