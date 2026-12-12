//go:build linux || darwin

package securelink

import (
	"errors"
	"sync"
)

// A factory that has started but has not proved transfer or cleanup keeps its
// original caller reachable. Cancellation or a missing return is not a close.
var authorityControlPairCallerCustody = struct {
	sync.Mutex
	live map[any]struct{}
}{live: make(map[any]struct{})}

func retainAuthorityControlPairCaller(caller any) {
	authorityControlPairCallerCustody.Lock()
	authorityControlPairCallerCustody.live[caller] = struct{}{}
	authorityControlPairCallerCustody.Unlock()
}

func releaseAuthorityControlPairCallerIfDone(caller any, owner *authorityControlPairOwner) (bool, error) {
	state := owner.status()
	if state.Started && !state.Returned {
		return false, errors.Join(errAuthorityControlPairUnknown, state.FirstError)
	}
	if state.Transferred {
		control, node, ok := owner.transferredOwners()
		if !ok {
			return false, errAuthorityControlPairUnknown
		}
		cs, ns := control.status(), node.status()
		if !cs.Confirmed || !ns.Confirmed {
			if cs.FirstError != nil {
				return false, cs.FirstError
			}
			if ns.FirstError != nil {
				return false, ns.FirstError
			}
			return false, errAuthorityTransferredClosePending
		}
	}
	if state.Started && !state.Transferred && !state.PhysicalComplete {
		if state.FirstError != nil {
			return false, state.FirstError
		}
		return false, errAuthorityControlPairUnknown
	}
	authorityControlPairCallerCustody.Lock()
	delete(authorityControlPairCallerCustody.live, caller)
	authorityControlPairCallerCustody.Unlock()
	return true, nil
}
