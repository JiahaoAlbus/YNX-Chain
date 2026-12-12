//go:build cloud_auth_v2 && cloud_auth_finite_get

package cloud

import (
	"context"
	"net/http"
	"reflect"

	"github.com/JiahaoAlbus/YNX-Chain/internal/developerauthority"
)

// This owner borrows only the original read child lifecycle. It grants no
// deployment authority and does not open an issuer, Source or nonce store.
type authIDEFiniteGETReadOwner struct {
	original *developerauthority.OriginalFiniteGETReadOwner
	catalog  *developerauthority.Catalog
	source   *developerauthority.OriginalIDEPublicationSourceOwner
}

func (a *authIDEFiniteGETReadOwner) ReleaseOriginalFiniteGETRequest(ctx context.Context, r *http.Request) (bool, error) {
	if a == nil || a.original == nil {
		return false, ErrDenied
	}
	return a.original.ReleaseOriginalFiniteGETRequest(ctx, r)
}

func (a *authIDEFiniteGETReadOwner) originalIDEReadCleanupMatches(authority IDEDeploymentAuthority) bool {
	base, ok := authority.(*AuthIDEDeploymentAuthority)
	return ok && base != nil && base.IDEDeveloperCatalogAccess != nil && a != nil && a.source != nil && a.catalog != nil && a.original != nil &&
		base.publication == a.catalog && base.IDEDeveloperCatalogAccess.catalog == a.catalog
}

// AttachOriginalIDEFiniteGETReadOwner binds the already-opened original
// receiver to the same catalog used by Cloud's existing Auth authority. This
// startup-only binding grants no read, execution or transport authority.
func (s *Server) AttachOriginalIDEFiniteGETReadOwner(ctx context.Context, catalog *developerauthority.Catalog, source developerauthority.OriginalSource) error {
	if s == nil || s.ideDeployments == nil || ctx == nil || ctx.Err() != nil || catalog == nil || s.ideDeployments.finiteReadOwner != nil {
		return ErrDenied
	}
	concrete, ok := source.(*developerauthority.OriginalIDEPublicationSourceOwner)
	base, baseOK := s.ideDeployments.authority.(*AuthIDEDeploymentAuthority)
	if !ok || concrete == nil || !baseOK || base == nil || base.IDEDeveloperCatalogAccess == nil ||
		base.publication != catalog || base.IDEDeveloperCatalogAccess.catalog != catalog {
		return ErrDenied
	}
	original, err := developerauthority.BindOriginalFiniteGETReadOwner(ctx, catalog, concrete)
	if original != nil {
		// Preserve any nonnil partial before status, even though the original
		// Auth bind currently acquires nothing and returns nil on failure.
		s.ideDeployments.finiteReadOwner = &authIDEFiniteGETReadOwner{original: original, catalog: catalog, source: concrete}
	}
	if err != nil {
		return err
	}
	// The original bind may have waited for Source custody after its first
	// context check. Retain any returned owner but never publish success for
	// a startup context which was cancelled while that bind was in flight.
	if err = ctx.Err(); err != nil {
		return err
	}
	if original == nil {
		return ErrDenied
	}
	return nil
}

// V2 reads can re-enter Catalog.Principal. For a finite GET that Catalog and
// Source must be exactly the owners of the child captured before Principal;
// an arbitrary V2 adapter could otherwise open an untracked foreign child.
func originalIDEV2ReadOwnerMatches(d *ideDeploymentService, r *http.Request) bool {
	if !requiresOriginalIDEV2ReadOwner(r) {
		return true
	}
	if d == nil {
		return false
	}
	read, readOK := d.finiteReadOwner.(*authIDEFiniteGETReadOwner)
	v2, v2OK := d.v2Authority.(*AuthIDEDeploymentV2Authority)
	return readOK && read.originalIDEReadCleanupMatches(d.authority) && v2OK && v2 != nil && v2.original != nil &&
		v2.catalog == read.catalog && v2.source == read.source && v2.original.MatchesOriginalCatalogSource(v2.catalog, v2.source)
}

// BorrowOriginalIDEFiniteGETConsumer borrows only an already-admitted child
// for the same live handler/request after its original operation read fence.
// It does not authenticate, consume a nonce, provide DATA, or open a receiver.
// The returned hold is also retained by the handler's original cleanup debt.
// The ownership handoff linearizes under the request-debt lock, so the caller
// must adopt even a concurrently retired hold and recheck it before transfer.
// If no transport was entered it may close locally; otherwise its transport
// owner closes it only after that transport's independent close witnesses.
func (s *Server) BorrowOriginalIDEFiniteGETConsumer(ctx context.Context, r *http.Request) (result *developerauthority.OriginalFiniteGETConsumerHold, resultErr error) {
	if s == nil || s.ideDeployments == nil || ctx == nil || r == nil ||
		!reflect.ValueOf(ctx).Comparable() || !reflect.ValueOf(r.Context()).Comparable() || ctx != r.Context() || ctx.Err() != nil ||
		(r.Body != nil && r.Body != http.NoBody) || !originalIDEDeploymentReadTarget(r) {
		return nil, ErrDenied
	}
	d := s.ideDeployments
	a, ok := d.finiteReadOwner.(*authIDEFiniteGETReadOwner)
	if d.finiteGETRefused || d.journal == nil || !ok || !a.originalIDEReadCleanupMatches(d.authority) {
		return nil, ErrDenied
	}
	d.readRequestDebts.mu.Lock()
	debt := d.readRequestDebts.pending[r]
	d.readRequestDebts.mu.Unlock()
	if debt == nil {
		return nil, ErrDenied
	}
	debt.mu.Lock()
	owner, sameOwner := debt.owner.(*authIDEFiniteGETReadOwner)
	if !sameOwner || owner != a || debt.request != r || !reflect.ValueOf(debt.ctx).Comparable() || debt.ctx != ctx || !debt.beginConsumerLocked() {
		debt.mu.Unlock()
		return nil, ErrDenied
	}
	debt.mu.Unlock()

	var candidate *developerauthority.OriginalFiniteGETConsumerHold
	defer func() {
		panicValue := recover()
		if panicValue != nil {
			resultErr = developerauthority.ErrUnknown
		}
		var selected originalIDEReadConsumerHold
		if candidate != nil { // do not retain a nonnil interface with a nil pointer
			selected = candidate
		}
		delivered, err := debt.finishConsumer(selected, resultErr)
		if delivered {
			result = candidate
		} else {
			result = nil
		}
		if err != nil {
			resultErr = err
		}
		debt.mu.Lock()
		retired := debt.retired
		debt.mu.Unlock()
		if retired && !delivered {
			d.readRequestDebts.release(r)
		}
		if panicValue != nil {
			panic(panicValue)
		}
	}()

	// ExistingOriginalFiniteGETPrincipal can only recheck the same verified
	// Go attempt; unlike normal admission it cannot enter a missing nonce.
	principal, err := a.source.ExistingOriginalFiniteGETPrincipal(ctx, r)
	if err != nil || principal.Account == "" {
		if err == nil {
			err = ErrDenied
		}
		return nil, err
	}
	op, err := d.journal.lookup(principal.Account, r.PathValue("request"))
	if err != nil {
		return nil, err
	}
	fence := d.originalReadFence(r, principal.Account, op)
	if err = fence(op); err != nil {
		return nil, err
	}
	candidate, err = a.original.BorrowOriginalFiniteGETConsumer(ctx, r)
	if err != nil || candidate == nil {
		if err == nil {
			err = ErrDenied
		}
		return nil, err
	}
	current, err := candidate.CurrentDATA()
	if err != nil || current != principal {
		if err == nil {
			err = ErrDenied
		}
		return nil, err
	}
	if err = fence(op); err != nil {
		return nil, err
	}
	return nil, nil // defer adopts the original nonnil hold before returning it
}
