package cloud

// The export audit is published in the original snapshot. A pending result is
// not a definite audit event and cannot be copied into a subsequent export.
// The journal records the actor but not the product; fail closed for that
// actor across products rather than guessing from a candidate snapshot.
func (s *Service) pendingExportAuditReadLocked(actor string) error {
	if s.objectWriteErr == nil {
		return nil
	}
	p := s.objectPending
	if p == nil {
		return s.objectWriteErr
	}
	if p.action == "data.export" && (p.actor == "" || p.actor == actor) {
		return s.objectWriteErr
	}
	return nil
}
