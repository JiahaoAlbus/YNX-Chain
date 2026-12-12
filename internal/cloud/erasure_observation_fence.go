package cloud

import "strings"

// The journal does not carry product. Block both product views of the affected
// actor while the original deletion or erasure snapshot remains unresolved.
func (s *Service) pendingErasureObservationLocked(actor string) error {
	if s.objectWriteErr == nil {
		return nil
	}
	p := s.objectPending
	if p == nil {
		return s.objectWriteErr
	}
	if !strings.HasPrefix(p.action, "blob.delete.") && !strings.HasPrefix(p.action, "data.erase.") {
		return nil
	}
	if p.actor == "" || p.actor == actor || p.actor == "sha256:"+hashBytes([]byte(actor)) {
		return s.objectWriteErr
	}
	return nil
}
func detachedErasureReceipt(r DataErasureReceipt) DataErasureReceipt {
	if r.Deleted != nil {
		m := make(map[string]int, len(r.Deleted))
		for k, v := range r.Deleted {
			m[k] = v
		}
		r.Deleted = m
	}
	if r.Retained != nil {
		m := make(map[string]string, len(r.Retained))
		for k, v := range r.Retained {
			m[k] = v
		}
		r.Retained = m
	}
	return r
}

// Only the non-erasure retry uses a snapshot audit event; its journal has no
// product, so the actor's audit and export cannot select a definite product.
func (s *Service) pendingDeletionAuditLocked(actor string) error {
	if s.objectWriteErr == nil {
		return nil
	}
	p := s.objectPending
	if p == nil {
		return s.objectWriteErr
	}
	if p.action == "blob.delete.retry" && (p.actor == "" || p.actor == actor) {
		return s.objectWriteErr
	}
	return nil
}
