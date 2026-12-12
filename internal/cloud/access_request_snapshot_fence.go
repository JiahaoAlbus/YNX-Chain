package cloud

// Caller holds s.mu. An uncertain request or decision is not a definitive
// request status, audit event, grant, or authorization to submit again.
func (s *Service) pendingAccessRequestSnapshotLocked() (*objectPendingCommit, bool) {
	if s.objectWriteErr == nil {
		return nil, false
	}
	p := s.objectPending
	if p == nil {
		return nil, true
	}
	switch p.action {
	case "access.request", "access.approved", "access.denied":
		return p, true
	}
	return nil, false
}
func (s *Service) pendingAccessRequestsReadLocked(id string) error {
	p, pending := s.pendingAccessRequestSnapshotLocked()
	if !pending {
		return nil
	}
	if p == nil || p.objectID == "" || p.objectID == id {
		return s.objectWriteErr
	}
	return nil
}
func (s *Service) pendingAccessAuditReadLocked(actor, product string) error {
	p, pending := s.pendingAccessRequestSnapshotLocked()
	if !pending {
		return nil
	}
	if p == nil {
		return s.objectWriteErr
	}
	obj, ok := s.state.Objects[p.objectID]
	if !ok {
		if p.actor == "" || p.actor == actor {
			return s.objectWriteErr
		}
		return nil
	}
	if obj.Product != product {
		return nil
	}
	if p.actor == "" || p.actor == actor || rank(s.role(actor, obj)) >= 3 {
		return s.objectWriteErr
	}
	return nil
}
func (s *Service) pendingAccessExportReadLocked(actor, product string) error {
	p, pending := s.pendingAccessRequestSnapshotLocked()
	if !pending {
		return nil
	}
	if p == nil {
		return s.objectWriteErr
	}
	obj, ok := s.state.Objects[p.objectID]
	if !ok {
		return s.objectWriteErr
	}
	if obj.Product != product || obj.Owner != actor {
		return nil
	}
	return s.objectWriteErr
}
