package cloud

import (
	"context"
	"encoding/json"
	"net/http"
	"regexp"
	"strings"
)

const grantRevokePrefix = "grant.revoke/v1:"

var originalGrantID = regexp.MustCompile(`^grant_[0-9a-f]{24}$`)

type grantRevokeInput struct {
	ObjectID string `json:"objectId"`
	GrantID  string `json:"grantId"`
}
type grantRevokeObservation struct {
	Outcome     string `json:"outcome"`
	ObjectID    string `json:"objectId,omitempty"`
	GrantID     string `json:"grantId,omitempty"`
	Fingerprint string `json:"fingerprint,omitempty"`
}

func grantRevokeFingerprint(in grantRevokeInput) string {
	return grantRevokePrefix + hashBytes([]byte(in.ObjectID+"\x00"+in.GrantID))
}
func grantRevokeRecordHash(g Grant) string {
	raw, err := json.Marshal(g)
	if err != nil {
		return ""
	}
	return hashBytes(raw)
}
func (s *Service) originalGrantRevokeLocked(actor, product, id string) (grantRevokeObservation, error) {
	unknown := grantRevokeObservation{Outcome: "UNKNOWN"}
	if s.objectWriteErr != nil {
		return unknown, nil
	}
	row, ok := s.state.ObjectOperations[objectOperationKey(actor, product, id)]
	if !ok {
		return unknown, nil
	}
	if !strings.HasPrefix(row.Fingerprint, grantRevokePrefix) {
		return unknown, errObjectOperationConflict
	}
	if _, err := s.requireInProduct(actor, product, row.ObjectID, 3); err != nil {
		return unknown, err
	}
	g, ok := s.state.Grants[row.GrantID]
	if !ok || g.ID != row.GrantID || g.ObjectID != row.ObjectID || g.RevokedAt == nil || row.Revision == "" || row.Revision != grantRevokeRecordHash(g) || row.Fingerprint != grantRevokeFingerprint(grantRevokeInput{ObjectID: row.ObjectID, GrantID: row.GrantID}) {
		return unknown, nil
	}
	return grantRevokeObservation{Outcome: "COMMITTED", ObjectID: row.ObjectID, GrantID: row.GrantID, Fingerprint: row.Fingerprint}, nil
}
func (s *Service) originalGrantRevoke(actor, product, id string, session *Session) (grantRevokeObservation, error) {
	release, err := s.beginStateCall()
	if err != nil {
		return grantRevokeObservation{}, err
	}
	defer release()
	if !validAccount(actor) || product != "cloud" || !objectRequestID.MatchString(id) {
		return grantRevokeObservation{}, ErrInvalid
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if session != nil && (session.Account != actor || session.Product != product) {
		return grantRevokeObservation{}, ErrDenied
	}
	if err = s.accessDecisionSessionCurrentLocked(session); err != nil {
		return grantRevokeObservation{}, err
	}
	return s.originalGrantRevokeLocked(actor, product, id)
}
func (s *Service) enterOriginalGrantRevoke(ctx context.Context, actor, product, id string, in grantRevokeInput, session *Session) (grantRevokeObservation, error) {
	release, err := s.beginStateCall()
	if err != nil {
		return grantRevokeObservation{}, err
	}
	defer release()
	if ctx == nil || !validAccount(actor) || product != "cloud" || !objectRequestID.MatchString(id) || in.ObjectID == "" || len(in.ObjectID) > 160 || strings.ContainsRune(in.ObjectID, 0) || !originalGrantID.MatchString(in.GrantID) {
		return grantRevokeObservation{}, ErrInvalid
	}
	if err = ctx.Err(); err != nil {
		return grantRevokeObservation{}, err
	}
	if err = s.objectWriteFence(); err != nil {
		return grantRevokeObservation{}, err
	}
	s.mu.Lock()
	defer s.unlockObjectState()
	if s.objectWriteErr != nil {
		return grantRevokeObservation{}, s.objectWriteErr
	}
	if err = ctx.Err(); err != nil {
		return grantRevokeObservation{}, err
	}
	if session != nil && (session.Account != actor || session.Product != product) {
		return grantRevokeObservation{}, ErrDenied
	}
	if err = s.accessDecisionSessionCurrentLocked(session); err != nil {
		return grantRevokeObservation{}, err
	}
	if _, err = s.requireInProduct(actor, product, in.ObjectID, 3); err != nil {
		return grantRevokeObservation{}, err
	}
	key, fp := objectOperationKey(actor, product, id), grantRevokeFingerprint(in)
	if row, ok := s.state.ObjectOperations[key]; ok {
		if row.Fingerprint != fp || row.ObjectID != in.ObjectID || row.GrantID != in.GrantID {
			return grantRevokeObservation{}, errObjectOperationConflict
		}
		return s.originalGrantRevokeLocked(actor, product, id)
	}
	grant, ok := s.state.Grants[in.GrantID]
	if !ok || grant.ObjectID != in.ObjectID {
		return grantRevokeObservation{}, ErrNotFound
	}
	if grant.RevokedAt != nil {
		return grantRevokeObservation{}, ErrInvalid
	}
	before, err := snapshotObjectState(s.state)
	if err != nil {
		return grantRevokeObservation{}, err
	}
	now := s.cfg.Now()
	grant.RevokedAt = &now
	s.state.Grants[in.GrantID] = grant
	if s.state.ObjectOperations == nil {
		s.state.ObjectOperations = make(map[string]objectCreateOperation)
	}
	s.state.ObjectOperations[key] = objectCreateOperation{Fingerprint: fp, ObjectID: in.ObjectID, GrantID: in.GrantID, Revision: grantRevokeRecordHash(grant)}
	if err = s.persistObjectState(before, "permission.revoke", actor, in.ObjectID, map[string]any{"grantId": in.GrantID}); err != nil {
		return grantRevokeObservation{}, err
	}
	return s.originalGrantRevokeLocked(actor, product, id)
}
func (s *Server) originalGrantRevoke(w http.ResponseWriter, r *http.Request, a Session) {
	w.Header().Set("Cache-Control", "no-store")
	if !requireCloudScope(w, a, "permissions.manage") {
		return
	}
	a.Scopes = append([]string(nil), a.Scopes...)
	id := r.PathValue("request")
	if r.Method == http.MethodGet {
		v, err := s.service.originalGrantRevoke(a.Account, a.Product, id, &a)
		writeResult(w, v, err)
		return
	}
	var in grantRevokeInput
	if !decode(w, r, &in, 4096) {
		return
	}
	v, err := s.service.enterOriginalGrantRevoke(r.Context(), a.Account, a.Product, id, in, &a)
	writeResult(w, v, err)
}
