package cloud

import "context"

// Retire prevents new owned jobs and requests cancellation of existing ones.
// Cancellation is not treated as evidence that a provider call has returned.
func (s *Service) retireOwnedAI() {
	if s == nil {
		return
	}
	if s.self != s {
		panic(ErrOriginalServiceIdentity)
	}
	s.aiMu.Lock()
	s.aiRetired = true
	cancels := make([]context.CancelFunc, 0, len(s.aiOwnedCancels))
	for _, cancel := range s.aiOwnedCancels {
		cancels = append(cancels, cancel)
	}
	if s.aiActive == 0 && !s.aiDrainClosed && s.aiDrained != nil {
		close(s.aiDrained)
		s.aiDrainClosed = true
	}
	s.aiMu.Unlock()
	for _, cancel := range cancels {
		cancel()
	}
}

func (s *Service) beginOwnedAI(id string) (context.Context, context.CancelFunc, error) {
	s.aiMu.Lock()
	defer s.aiMu.Unlock()
	if s.aiRetired {
		return nil, nil, ErrOriginalPrivateHostUnavailable
	}
	if s.aiOwnedCancels == nil {
		s.aiOwnedCancels = make(map[string]context.CancelFunc)
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.aiOwnedCancels[id] = cancel
	s.aiActive++
	return ctx, cancel, nil
}

func (s *Service) finishOwnedAI(id string) {
	s.aiMu.Lock()
	defer s.aiMu.Unlock()
	delete(s.aiOwnedCancels, id)
	s.aiActive--
	if s.aiRetired && s.aiActive == 0 && !s.aiDrainClosed && s.aiDrained != nil {
		close(s.aiDrained)
		s.aiDrainClosed = true
	}
}

func (s *Service) ownedAIDrained() bool {
	if s == nil {
		return true
	}
	if s.self != s {
		return false
	}
	s.aiMu.Lock()
	defer s.aiMu.Unlock()
	return s.aiRetired && s.aiActive == 0
}

// RetireOwnedWorkers stops new AI jobs and requests cancellation of the
// original jobs. Other Service borrowers still require their own drain.
func (s *Service) RetireOwnedWorkers() { s.retireOwnedAI() }

// JoinOwnedWorkers reports success only after the original AI calls return.
func (s *Service) JoinOwnedWorkers(ctx context.Context) error {
	if s == nil {
		return ErrInvalid
	}
	if s.self != s {
		return ErrOriginalServiceIdentity
	}
	if ctx == nil {
		return ErrInvalid
	}
	s.aiMu.Lock()
	retired, drained := s.aiRetired, s.aiDrained
	s.aiMu.Unlock()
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
