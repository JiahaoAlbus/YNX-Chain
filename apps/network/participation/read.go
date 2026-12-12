package participation

import "context"

// ReadEntry is the normal public read of the retained original local entry.
// It keeps UNKNOWN readable even without Wallet or after an explicit revoke,
// but a closed/lost/failed journal owner never reports a successful old read.
// No Reader/Wallet call, recovery, mutation or replacement operation occurs.
// Get remains a compatibility-only in-memory snapshot for internal callers.
func (s *Service) ReadEntry(ctx context.Context, id string) (Entry, bool, error) {
	if ctx == nil || !reference(id) {
		return Entry{}, false, ErrInvalid
	}
	if err := ctx.Err(); err != nil {
		return Entry{}, false, err
	}
	if s == nil {
		return Entry{}, false, ErrUnavailable
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return Entry{}, false, err
	}
	if s.closed || s.persistErr != nil || s.reader == nil || s.lock == nil || s.lock.Check() != nil || s.data.Entries == nil {
		return Entry{}, false, ErrUnavailable
	}
	entry, found := s.data.Entries[id]
	if found && entry.ID != id {
		return Entry{}, false, ErrUnavailable
	}
	if err := ctx.Err(); err != nil {
		return Entry{}, false, err
	}
	if !found {
		return Entry{}, false, nil
	}
	return cloneEntry(entry), true, nil
}
