package cloud

// The pending journal holds the original operation but not the deleted
// object's product or ACL. Never turn its candidate into a definite result.
func (s *Service) pendingPermanentDeleteLocked() (*objectPendingCommit, bool) {
	if s.objectWriteErr == nil {
		return nil, false
	}
	p := s.objectPending
	if p == nil {
		return nil, true
	}
	return p, p.action == "object.delete"
}
func (s *Service) pendingPermanentDeleteObjectLocked(id string) error {
	p, pending := s.pendingPermanentDeleteLocked()
	if !pending {
		return nil
	}
	if p == nil || p.objectID == "" || p.objectID == id {
		return s.objectWriteErr
	}
	return nil
}
func (s *Service) pendingPermanentDeleteListLocked(opt ListOptions) error {
	p, pending := s.pendingPermanentDeleteLocked()
	if !pending {
		return nil
	}
	if p == nil || opt.View == "trash" {
		return s.objectWriteErr
	}
	return nil
}
func (s *Service) pendingPermanentDeleteAuditLocked(actor string) error {
	p, pending := s.pendingPermanentDeleteLocked()
	if !pending {
		return nil
	}
	if p == nil || p.actor == "" || p.actor == actor {
		return s.objectWriteErr
	}
	return nil
}
