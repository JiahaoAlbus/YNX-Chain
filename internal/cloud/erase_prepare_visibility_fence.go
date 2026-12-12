package cloud

// A prepare snapshot removes objects, grants and sessions together. The
// journal identifies its receipt but not its previous selection. The candidate
// receipt may narrow the product only when bound to the journal actor.
func (s *Service) pendingErasePrepareProductLocked(product string) error {
	if s.objectWriteErr == nil {
		return nil
	}
	p := s.objectPending
	if p == nil {
		return s.objectWriteErr
	}
	if p.action != "data.erase.prepare" {
		return nil
	}
	if r, ok := s.state.DataErasures[p.objectID]; ok && p.actor == "sha256:"+r.OwnerHash && (r.Product == "cloud" || r.Product == "docs") && product != "" && product != r.Product {
		return nil
	}
	return s.objectWriteErr
}
func (s *Service) pendingErasePrepareSessionLocked(session Session, exists bool) error {
	if s.objectWriteErr == nil {
		return nil
	}
	p := s.objectPending
	if p == nil {
		return s.objectWriteErr
	}
	if p.action != "data.erase.prepare" {
		return nil
	}
	// A missing candidate session could have been erased by this original; its
	// former account is unavailable, so 401 is not a confirmed outcome.
	if !exists {
		return s.objectWriteErr
	}
	if p.actor == "" || p.actor == "sha256:"+hashBytes([]byte(session.Account)) {
		return s.pendingErasePrepareProductLocked(session.Product)
	}
	return nil
}
