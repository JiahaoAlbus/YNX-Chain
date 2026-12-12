package cloud

// An egress audit event is part of the same snapshot as its meter. While its
// publication is unknown, an observer who could see that event cannot receive
// a definite audit or export result. The retained journal remains authoritative.
func (s *Service) pendingEgressAuditReadLocked(actor, product string) error {
	if s.objectWriteErr == nil {
		return nil
	}
	p := s.objectPending
	if p == nil {
		return s.objectWriteErr
	}
	if p.action != "meter.egress" {
		return nil
	}
	obj, ok := s.state.Objects[p.objectID]
	if !ok {
		return s.objectWriteErr
	}
	if obj.Product != product {
		return nil
	}
	if p.actor == "" || p.actor == actor || rank(s.role(actor, obj)) >= 3 {
		return s.objectWriteErr
	}
	return nil
}
