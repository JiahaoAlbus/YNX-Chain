package cloud

import (
	"context"
	"net/http"
	"reflect"
	"strings"
)

// The original decision and its grant are part of the same snapshot. These
// observations never authorize a caller or claim that a grant remains active.
const accessDecisionPrefix = "access.decision/v1:"

type accessDecisionInput struct {
	ObjectID        string `json:"objectId"`
	AccessRequestID string `json:"accessRequestId"`
	Decision        string `json:"decision"`
}
type accessDecisionObservation struct {
	Outcome         string `json:"outcome"`
	ObjectID        string `json:"objectId,omitempty"`
	AccessRequestID string `json:"accessRequestId,omitempty"`
	Decision        string `json:"decision,omitempty"`
	GrantID         string `json:"grantId,omitempty"`
	Fingerprint     string `json:"fingerprint,omitempty"`
}

func accessDecisionFingerprint(in accessDecisionInput) string {
	return accessDecisionPrefix + hashBytes([]byte(in.ObjectID+"\x00"+in.AccessRequestID+"\x00"+in.Decision))
}
func accessDecisionTarget(r AccessRequest) string {
	return hashBytes([]byte(r.Requester + "\x00" + r.RequestedRole))
}
func validAccessDecision(in accessDecisionInput) bool {
	return len(in.ObjectID) > 0 && len(in.ObjectID) <= 160 && !strings.ContainsRune(in.ObjectID, 0) && len(in.AccessRequestID) > 0 && len(in.AccessRequestID) <= 160 && !strings.ContainsRune(in.AccessRequestID, 0) && (in.Decision == "approved" || in.Decision == "denied")
}

// Caller holds s.mu. A middleware Session is only a selection; it must still
// be the exact unexpired original session at the decision/read linearization.
func (s *Service) accessDecisionSessionCurrentLocked(selected *Session) error {
	if selected == nil {
		return nil
	} // internal owner calls do not enter HTTP
	if selected.TokenHash == "" {
		return ErrDenied
	}
	current, ok := s.state.Sessions[selected.TokenHash]
	if err := s.pendingErasePrepareSessionLocked(current, ok); err != nil {
		return err
	}
	if !ok || !current.ExpiresAt.After(s.cfg.Now()) || !reflect.DeepEqual(current, *selected) {
		return ErrDenied
	}
	for _, scope := range current.Scopes {
		if scope == "permissions.manage" {
			return nil
		}
	}
	return ErrDenied
}
func (s *Service) originalAccessDecisionLocked(actor, product, requestID string) (accessDecisionObservation, error) {
	unknown := accessDecisionObservation{Outcome: "UNKNOWN"}
	if s.objectWriteErr != nil {
		return unknown, nil
	}
	row, ok := s.state.ObjectOperations[objectOperationKey(actor, product, requestID)]
	if !ok {
		return unknown, nil
	}
	if !strings.HasPrefix(row.Fingerprint, accessDecisionPrefix) {
		return unknown, errObjectOperationConflict
	}
	if _, err := s.requireInProduct(actor, product, row.ObjectID, 3); err != nil {
		return unknown, err
	}
	r, ok := s.state.AccessRequests[row.AccessRequestID]
	if !ok || r.ObjectID != row.ObjectID || r.DecidedBy != actor || r.DecidedAt == nil || (r.Status != "approved" && r.Status != "denied") || row.Revision != accessDecisionTarget(r) || row.Fingerprint != accessDecisionFingerprint(accessDecisionInput{ObjectID: r.ObjectID, AccessRequestID: r.ID, Decision: r.Status}) {
		return unknown, nil
	}
	if r.Status == "approved" {
		g, ok := s.state.Grants[row.GrantID]
		if !ok || g.ID != row.GrantID || g.ObjectID != r.ObjectID || g.Principal != r.Requester || g.Role != r.RequestedRole || g.CreatedBy != actor {
			return unknown, nil
		}
	} else if row.GrantID != "" {
		return unknown, nil
	}
	return accessDecisionObservation{Outcome: "COMMITTED", ObjectID: r.ObjectID, AccessRequestID: r.ID, Decision: r.Status, GrantID: row.GrantID, Fingerprint: row.Fingerprint}, nil
}
func (s *Service) originalAccessDecision(actor, product, requestID string) (accessDecisionObservation, error) {
	return s.originalAccessDecisionForSession(actor, product, requestID, nil)
}
func (s *Service) originalAccessDecisionForSession(actor, product, requestID string, selected *Session) (accessDecisionObservation, error) {
	release, err := s.beginStateCall()
	if err != nil {
		return accessDecisionObservation{}, err
	}
	defer release()
	if !validAccount(actor) || product != "cloud" || !objectRequestID.MatchString(requestID) {
		return accessDecisionObservation{}, ErrInvalid
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if selected != nil && (selected.Account != actor || selected.Product != product) {
		return accessDecisionObservation{}, ErrDenied
	}
	if err := s.accessDecisionSessionCurrentLocked(selected); err != nil {
		return accessDecisionObservation{}, err
	}
	return s.originalAccessDecisionLocked(actor, product, requestID)
}
func (s *Service) enterOriginalAccessDecision(ctx context.Context, actor, product, requestID string, in accessDecisionInput) (accessDecisionObservation, error) {
	return s.enterOriginalAccessDecisionForSession(ctx, actor, product, requestID, in, nil)
}
func (s *Service) enterOriginalAccessDecisionForSession(ctx context.Context, actor, product, requestID string, in accessDecisionInput, selected *Session) (accessDecisionObservation, error) {
	release, err := s.beginStateCall()
	if err != nil {
		return accessDecisionObservation{}, err
	}
	defer release()
	if ctx == nil || !validAccount(actor) || product != "cloud" || !objectRequestID.MatchString(requestID) || !validAccessDecision(in) {
		return accessDecisionObservation{}, ErrInvalid
	}
	if err = ctx.Err(); err != nil {
		return accessDecisionObservation{}, err
	}
	if err = s.objectWriteFence(); err != nil {
		return accessDecisionObservation{}, err
	}
	s.mu.Lock()
	defer s.unlockObjectState()
	if s.objectWriteErr != nil {
		return accessDecisionObservation{}, s.objectWriteErr
	}
	if err = ctx.Err(); err != nil {
		return accessDecisionObservation{}, err
	}
	if selected != nil && (selected.Account != actor || selected.Product != product) {
		return accessDecisionObservation{}, ErrDenied
	}
	if err = s.accessDecisionSessionCurrentLocked(selected); err != nil {
		return accessDecisionObservation{}, err
	}
	if _, err = s.requireInProduct(actor, product, in.ObjectID, 3); err != nil {
		return accessDecisionObservation{}, err
	}
	key, fp := objectOperationKey(actor, product, requestID), accessDecisionFingerprint(in)
	if row, ok := s.state.ObjectOperations[key]; ok {
		if row.Fingerprint != fp || row.ObjectID != in.ObjectID || row.AccessRequestID != in.AccessRequestID {
			return accessDecisionObservation{}, errObjectOperationConflict
		}
		return s.originalAccessDecisionLocked(actor, product, requestID)
	}
	r, ok := s.state.AccessRequests[in.AccessRequestID]
	if !ok || r.ObjectID != in.ObjectID || r.Status != "pending" {
		return accessDecisionObservation{}, ErrInvalid
	}
	before, err := snapshotObjectState(s.state)
	if err != nil {
		return accessDecisionObservation{}, err
	}
	now := s.cfg.Now()
	r.Status = in.Decision
	r.DecidedAt = &now
	r.DecidedBy = actor
	s.state.AccessRequests[r.ID] = r
	grantID := ""
	if in.Decision == "approved" {
		g := s.publishGrantLocked(actor, in.ObjectID, r.Requester, r.RequestedRole, nil)
		grantID = g.ID
	}
	if s.state.ObjectOperations == nil {
		s.state.ObjectOperations = make(map[string]objectCreateOperation)
	}
	s.state.ObjectOperations[key] = objectCreateOperation{Fingerprint: fp, ObjectID: in.ObjectID, AccessRequestID: r.ID, GrantID: grantID, Revision: accessDecisionTarget(r)}
	if err = s.persistObjectState(before, "access."+in.Decision, actor, in.ObjectID, map[string]any{"requestId": r.ID}); err != nil {
		return accessDecisionObservation{}, err
	}
	return s.originalAccessDecisionLocked(actor, product, requestID)
}
func (s *Server) originalAccessDecision(w http.ResponseWriter, r *http.Request, a Session) {
	w.Header().Set("Cache-Control", "no-store")
	if !requireCloudScope(w, a, "permissions.manage") {
		return
	}
	a.Scopes = append([]string(nil), a.Scopes...)
	id := r.PathValue("request")
	if r.Method == http.MethodGet {
		v, err := s.service.originalAccessDecisionForSession(a.Account, a.Product, id, &a)
		writeResult(w, v, err)
		return
	}
	var in accessDecisionInput
	if !decode(w, r, &in, 4096) {
		return
	}
	v, err := s.service.enterOriginalAccessDecisionForSession(r.Context(), a.Account, a.Product, id, in, &a)
	writeResult(w, v, err)
}
