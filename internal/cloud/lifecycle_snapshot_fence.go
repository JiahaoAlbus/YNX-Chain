package cloud

import "strings"

// Caller holds s.mu. A journal identifies the original uncertain snapshot;
// it is not evidence that the provider did or did not perform an operation.
func (s *Service) pendingLifecycleSnapshotLocked() (*objectPendingCommit, bool) {
	if s.objectWriteErr == nil {
		return nil, false
	}
	p := s.objectPending
	if p == nil {
		return nil, true
	}
	if strings.HasPrefix(p.action, "storage.transition.") {
		return p, true
	}
	return nil, false
}

func (s *Service) pendingLifecycleObjectReadLocked(id string) error {
	p, pending := s.pendingLifecycleSnapshotLocked()
	if !pending {
		return nil
	}
	if p == nil || (p.action == "storage.transition.completed" && (p.objectID == "" || p.objectID == id)) {
		return s.objectWriteErr
	}
	return nil
}

func (s *Service) pendingLifecycleCollectionReadLocked(actor, product string) error {
	p, pending := s.pendingLifecycleSnapshotLocked()
	if !pending {
		return nil
	}
	if p == nil {
		return s.objectWriteErr
	}
	if p.action != "storage.transition.completed" {
		return nil
	}
	obj, ok := s.state.Objects[p.objectID]
	if !ok {
		return s.objectWriteErr
	}
	if product != "" && obj.Product != product {
		return nil
	}
	if rank(s.role(actor, obj)) == 0 {
		return nil
	}
	return s.objectWriteErr
}

func (s *Service) pendingLifecycleTransitionsReadLocked(actor, product, objectID string) error {
	p, pending := s.pendingLifecycleSnapshotLocked()
	if !pending {
		return nil
	}
	if p == nil || p.actor == "" || p.objectID == "" {
		return s.objectWriteErr
	}
	if p.actor != actor || (objectID != "" && objectID != p.objectID) {
		return nil
	}
	obj, ok := s.state.Objects[p.objectID]
	if !ok {
		return s.objectWriteErr
	}
	if product != obj.Product {
		return nil
	}
	return s.objectWriteErr
}

func (s *Service) pendingLifecycleAuditReadLocked(actor, product string) error {
	p, pending := s.pendingLifecycleSnapshotLocked()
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
	if p.actor == "" {
		return s.objectWriteErr
	}
	if p.actor == actor || rank(s.role(actor, obj)) >= 3 {
		return s.objectWriteErr
	}
	return nil
}
