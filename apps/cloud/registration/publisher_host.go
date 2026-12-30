//go:build ide_ledger_custodian && ide_publisher_review

package developerauthority

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"sync/atomic"
	"time"
)

// Only the independently admitted custodian retains this selection. Never
// reconstruct expected from a submitted envelope, IDE, or a ledger lookup.
type publisherSelection struct {
	expected             firstStatement
	rolePin, decisionPin OriginalVerifierFile
	roleBytes, anchor    string
	height               uint64
	ledger, review       *sql.DB
	reviewDB, reader     string
	recovery             bool
}
type publisherAdmission interface {
	currentPublisher(context.Context) (publisherSelection, error)
	releasePublisher() error
}

type publisherHost struct {
	taken     atomic.Bool
	selected  publisherSelection
	admission publisherAdmission
}

func (s publisherSelection) custody() (*publisherCustody, error) {
	v := s.expected
	if v.Purpose != firstPurpose || v.Ref.Kind != "publisher" || !deploymentV2U64(v.Ref.Rev) || !deploymentV2U64(v.Epoch) ||
		v.Original != s.rolePin.SHA256 || s.rolePin.SHA256 != hash([]byte(s.roleBytes)) || s.rolePin.Bytes != int64(len(s.roleBytes)) ||
		s.rolePin.Bytes > 32768 || s.rolePin.Path == s.decisionPin.Path || s.rolePin.SHA256 == s.decisionPin.SHA256 ||
		s.ledger == nil || s.review == nil || s.ledger == s.review || v.Database == s.reviewDB || v.Role == s.reader ||
		!approvalHex.MatchString(s.anchor) || v.Submitter == v.Authority {
		return nil, ErrDenied
	}
	for _, p := range []OriginalVerifierFile{s.rolePin, s.decisionPin} {
		if !filepath.IsAbs(p.Path) || filepath.Clean(p.Path) != p.Path || p.Bytes <= 0 || p.Bytes > 393216 || !approvalHex.MatchString(p.SHA256) {
			return nil, ErrDenied
		}
	}
	for _, x := range []string{v.Source, v.Instance, v.Operation, v.Current, v.Database, v.Role, v.Ref.Realm, v.Ref.Tenant, v.Ref.ID, v.Authority, v.Policy, v.Decision, v.Revocation, v.Submitter, s.reader, s.reviewDB} {
		if !text(x) {
			return nil, ErrDenied
		}
	}
	return &publisherCustody{recoveryOnly: s.recovery, databaseTarget: v.Database, db: s.ledger,
		source: v.Source, instance: v.Instance, role: v.Role, operation: v.Operation, epoch: v.Epoch, current: v.Current,
		ref: v.Ref, originalPin: s.rolePin, decisionPin: s.decisionPin}, nil
}

func (s publisherSelection) current(ctx context.Context, a publisherAdmission) error {
	if ctx == nil || ctx.Err() != nil || a == nil {
		return ErrDenied
	}
	observed, e := a.currentPublisher(ctx)
	if e != nil {
		return publisherUnknown(e)
	}
	now := time.Now().UnixMilli()
	if observed != s || s.expected.Issued <= 0 || now < s.expected.Issued || now >= s.expected.Expires {
		return ErrDenied
	}
	return ctx.Err()
}

// Each entry consumes one retained application lease, including on failure.
// The ledger, not this local flag, owns cross-process operation exclusion.
func (h *publisherHost) register(ctx context.Context) error { return h.run(ctx, false) }
func (h *publisherHost) observe(ctx context.Context) error  { return h.run(ctx, true) }
func (h *publisherHost) run(ctx context.Context, recovery bool) (result error) {
	if h == nil || !h.taken.CompareAndSwap(false, true) {
		return ErrUnknown
	}
	s, a := h.selected, h.admission
	if a == nil {
		return ErrDenied
	}
	defer func() {
		if e := a.releasePublisher(); e != nil {
			result = publisherUnknown(errors.Join(result, e))
		}
		if ctx != nil && ctx.Err() != nil {
			result = publisherUnknown(errors.Join(result, ctx.Err()))
		}
		if result == nil && time.Now().UnixMilli() >= s.expected.Expires {
			result = ErrUnknown
		}
	}()
	if ctx == nil || ctx.Err() != nil || s.recovery != recovery {
		return ErrDenied
	}
	if _, ok := ctx.Deadline(); !ok {
		return ErrDenied
	}
	original, e := s.custody()
	if e != nil {
		return e
	}
	owner := firstOwner{publisherOriginal: s.roleBytes, authorityPin: s.anchor, minimumHeight: s.height,
		ledger: s.ledger, review: s.review, database: s.expected.Database, role: s.expected.Role, reviewDB: s.reviewDB,
		reader: s.reader, submitter: s.expected.Submitter, recovery: s.recovery, selection: s, admission: a}
	if err := bindFirstOwner(ctx, owner, original); err != nil {
		return err
	}
	if recovery {
		result = original.observe(ctx)
	} else {
		result = installReviewed(ctx, original)
	}
	if result == nil {
		if e := s.current(ctx, a); e != nil {
			return publisherUnknown(e)
		}
	}
	return result
}
