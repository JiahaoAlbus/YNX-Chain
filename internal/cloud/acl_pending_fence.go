package cloud

// Caller holds s.mu. The journal survives a cold open; an unresolved ACL
// publication cannot be used as either an allow or a definite deny.
func (s *Service) pendingACLLocked() (*objectPendingCommit, bool) {
	if s.objectWriteErr == nil {
		return nil, false
	}
	p := s.objectPending
	if p == nil {
		return nil, true
	} // Unknown cause: do not invent a safe ACL.
	switch p.action {
	case "permission.grant", "permission.revoke", "permission.set", "access.approved":
		return p, true
	default:
		return nil, false
	}
}

func (s *Service) pendingACLObjectReadLocked(actor string, obj Object) error {
	p, pending := s.pendingACLLocked()
	if !pending || actor == obj.Owner {
		return nil
	}
	if p == nil {
		return s.objectWriteErr
	}
	seen := map[string]bool{}
	for {
		if obj.ID == p.objectID {
			return s.objectWriteErr
		}
		if obj.ParentID == "" {
			return nil
		}
		if seen[obj.ID] {
			return s.objectWriteErr
		}
		seen[obj.ID] = true
		parent, ok := s.state.Objects[obj.ParentID]
		if !ok {
			return s.objectWriteErr
		}
		obj = parent
	}
}

// A list can omit an object whose newly granted authorization is unresolved,
// so inspecting only already-visible rows would incorrectly claim completeness.
func (s *Service) pendingACLCollectionReadLocked(actor, product string) error {
	p, pending := s.pendingACLLocked()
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
	if product != "" && obj.Product != product {
		return nil
	}
	if actor == obj.Owner {
		return nil
	}
	return s.objectWriteErr
}
