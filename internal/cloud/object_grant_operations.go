package cloud

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"time"
)

// grantOnceInProduct retains the legacy append semantics. The caller owns the
// original request identity; it is neither a credential nor authorization.
func (s *Service) grantOnceInProduct(ctx context.Context, actor, product, id, requestID, principal, role string, expires *time.Time) error {
	release, err := s.beginStateCall()
	if err != nil {
		return err
	}
	defer release()
	if ctx == nil || !objectRequestID.MatchString(requestID) || !validAccount(principal) || (role != "viewer" && role != "editor") {
		return ErrInvalid
	}
	var expiry *time.Time
	selection := ObjectMutationSelection{Action: "grant-create", ObjectID: id, TargetSHA256: objectAccessTargetBinding(principal), Role: role}
	if expires != nil {
		value := expires.UTC()
		expiry = &value
		selection.ExpiresAt = value.Format(time.RFC3339Nano)
	}
	raw, err := json.Marshal(selection)
	if err != nil {
		return err
	}
	fingerprint := hashBytes(raw)
	s.mu.Lock()
	defer s.unlockObjectState()
	obj, err := s.requireInProduct(actor, product, id, 3)
	if err != nil {
		return err
	}
	if err = ctx.Err(); err != nil {
		return err
	}
	if s.objectWriteErr != nil {
		return s.objectWriteErr
	}
	key := objectOperationKey(actor, obj.Product, requestID)
	if original, ok := s.state.ObjectOperations[key]; ok {
		if original.Selection == nil || original.Fingerprint != fingerprint || original.ObjectID != id || original.GrantID == "" {
			return errObjectOperationConflict
		}
		return nil
	}
	if principal == obj.Owner || (expiry != nil && !expiry.After(s.cfg.Now())) {
		return ErrInvalid
	}
	before, err := snapshotObjectState(s.state)
	if err != nil {
		return err
	}
	grant := s.publishGrantLocked(actor, id, principal, role, expiry)
	if s.state.ObjectOperations == nil {
		s.state.ObjectOperations = map[string]objectCreateOperation{}
	}
	var binding *ObjectBinding
	if obj.Binding != nil {
		b := *obj.Binding
		binding = &b
	}
	s.state.ObjectOperations[key] = objectCreateOperation{Fingerprint: fingerprint, ObjectID: id, Selection: &selection, Version: obj.Version, Revision: strconv.FormatUint(objectRevision(obj), 10), Binding: binding, GrantID: grant.ID}
	return s.persistObjectState(before, "permission.grant", actor, id, map[string]any{"principal": principal, "role": role, "expiresAt": grantExpiryDetail(expiry)})
}

func (s *Server) createOriginalGrant(w http.ResponseWriter, r *http.Request, session Session) {
	if !requireCloudScope(w, session, "permissions.manage") {
		return
	}
	var req struct {
		Principal string     `json:"principal"`
		Role      string     `json:"role"`
		ExpiresAt *time.Time `json:"expiresAt"`
	}
	if !decode(w, r, &req, 4096) {
		return
	}
	id, requestID := r.PathValue("id"), r.PathValue("request")
	if err := s.service.grantOnceInProduct(r.Context(), session.Account, session.Product, id, requestID, req.Principal, req.Role, req.ExpiresAt); err != nil {
		writeServiceError(w, err)
		return
	}
	observation, err := s.service.GetObjectOperation(session.Account, session.Product, requestID)
	writeResult(w, observation, err)
}
