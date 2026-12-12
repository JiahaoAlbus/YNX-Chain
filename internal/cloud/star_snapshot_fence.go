package cloud

import "strings"

// The retained object.star journal is not proof of the published star value.
// Caller holds s.mu; read fences never modify or retry the original operation.
func (s *Service) pendingStarSnapshotLocked() (*objectPendingCommit, bool) {
	if s.objectWriteErr == nil {
		return nil, false
	}
	p := s.objectPending
	if p == nil {
		return nil, true
	}
	if p.action == "object.star" {
		return p, true
	}
	return nil, false
}
func (s *Service) pendingStarObjectReadLocked(id string) error {
	p, pending := s.pendingStarSnapshotLocked()
	if !pending {
		return nil
	}
	if p == nil || p.objectID == "" || p.objectID == id {
		return s.objectWriteErr
	}
	return nil
}
func (s *Service) pendingStarCollectionReadLocked(actor string, opt ListOptions) error {
	p, pending := s.pendingStarSnapshotLocked()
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
	if opt.Product != "" && obj.Product != opt.Product {
		return nil
	}
	if rank(s.role(actor, obj)) == 0 {
		return nil
	}
	if opt.View != "trash" && !s.objectVisibleInTreeLocked(obj) {
		return nil
	}
	switch opt.View {
	case "trash":
		if obj.TrashedAt == nil {
			return nil
		}
	case "starred", "recent":
		// The selected star value is uncertain, so either value can belong.
		if obj.TrashedAt != nil {
			return nil
		}
	default:
		if obj.TrashedAt != nil || obj.ParentID != opt.ParentID {
			return nil
		}
	}
	q := strings.ToLower(strings.TrimSpace(opt.Query))
	if q != "" && !strings.Contains(strings.ToLower(obj.Name), q) {
		return nil
	}
	return s.objectWriteErr
}
func (s *Service) pendingStarAuditReadLocked(actor, product string) error {
	p, pending := s.pendingStarSnapshotLocked()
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
func (s *Service) pendingStarExportReadLocked(actor, product string) error {
	p, pending := s.pendingStarSnapshotLocked()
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
