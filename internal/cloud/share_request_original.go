package cloud

import (
	"net/http"
	"strings"
)

const shareRequestPrefix = "share.request/v1:"

type shareRequestInput struct {
	ObjectID string `json:"objectId"`
	Token    string `json:"token"`
	Role     string `json:"role"`
	Message  string `json:"message"`
}
type shareRequestObservation struct {
	Outcome         string `json:"outcome"`
	ObjectID        string `json:"objectId,omitempty"`
	AccessRequestID string `json:"accessRequestId,omitempty"`
	Fingerprint     string `json:"fingerprint,omitempty"`
}

func shareRequestFingerprint(in shareRequestInput) string {
	return shareRequestPrefix + hashBytes([]byte(in.ObjectID+"\x00"+hashBytes([]byte(in.Token))+"\x00"+in.Role+"\x00"+hashBytes([]byte(in.Message))))
}
func (s *Service) createOriginalShareRequest(actor, product, requestID string, in shareRequestInput) (shareRequestObservation, error) {
	release, err := s.beginStateCall()
	if err != nil {
		return shareRequestObservation{}, err
	}
	defer release()
	if !validAccount(actor) || product != "cloud" || !objectRequestID.MatchString(requestID) || len(in.ObjectID) == 0 || len(in.ObjectID) > 160 || strings.ContainsRune(in.ObjectID, 0) || in.Role != "viewer" || len(in.Message) > 500 || len(in.Token) < 1 || len(in.Token) > 256 {
		return shareRequestObservation{}, ErrInvalid
	}
	if err = s.objectWriteFence(); err != nil {
		return shareRequestObservation{}, err
	}
	s.mu.Lock()
	defer s.unlockObjectState()
	if s.objectWriteErr != nil {
		return shareRequestObservation{}, s.objectWriteErr
	}
	key, fp := objectOperationKey(actor, product, requestID), shareRequestFingerprint(in)
	if original, ok := s.state.ObjectOperations[key]; ok {
		if original.Fingerprint != fp {
			return shareRequestObservation{}, errObjectOperationConflict
		}
		return s.observeOriginalShareRequestLocked(actor, product, requestID)
	}
	obj, ok := s.state.Objects[in.ObjectID]
	if !ok || obj.Product != product || !s.objectVisibleInTreeLocked(obj) {
		return shareRequestObservation{}, ErrDenied
	}
	found := false
	for _, l := range s.state.Links {
		if l.ObjectID == in.ObjectID && s.linkTokenHashLocked(l) == hashBytes([]byte(in.Token)) && l.Role == "viewer" && l.RevokedAt == nil && l.ExpiresAt.After(s.cfg.Now()) {
			if _, _, err = s.originalLinkVersionLocked(l); err != nil {
				return shareRequestObservation{}, err
			}
			found = true
			break
		}
	}
	if !found {
		return shareRequestObservation{}, ErrDenied
	}
	before, err := snapshotObjectState(s.state)
	if err != nil {
		return shareRequestObservation{}, err
	}
	a := AccessRequest{ID: newID("access"), ObjectID: in.ObjectID, Requester: actor, RequestedRole: in.Role, Message: in.Message, Status: "pending", CreatedAt: s.cfg.Now()}
	s.state.AccessRequests[a.ID] = a
	if s.state.ObjectOperations == nil {
		s.state.ObjectOperations = make(map[string]objectCreateOperation)
	}
	s.state.ObjectOperations[key] = objectCreateOperation{Fingerprint: fp, ObjectID: in.ObjectID, GrantID: a.ID}
	if err = s.persistObjectState(before, "access.request", actor, in.ObjectID, map[string]any{"role": in.Role}); err != nil {
		return shareRequestObservation{}, err
	}
	return s.observeOriginalShareRequestLocked(actor, product, requestID)
}
func (s *Service) observeOriginalShareRequestLocked(actor, product, requestID string) (shareRequestObservation, error) {
	unknown := shareRequestObservation{Outcome: "UNKNOWN"}
	if s.objectWriteErr != nil {
		return unknown, nil
	}
	op, ok := s.state.ObjectOperations[objectOperationKey(actor, product, requestID)]
	if !ok {
		return unknown, nil
	}
	if !strings.HasPrefix(op.Fingerprint, shareRequestPrefix) {
		return shareRequestObservation{}, errObjectOperationConflict
	}
	// grantId already existed in the original operation snapshot. In this
	// fingerprint namespace it carries the access request ID, never a grant.
	// Retain read compatibility with the first isolated candidate's field.
	accessID := op.GrantID
	if op.AccessRequestID != "" {
		if accessID != "" && accessID != op.AccessRequestID {
			return unknown, nil
		}
		accessID = op.AccessRequestID
	}
	a, ok := s.state.AccessRequests[accessID]
	if !ok || a.Requester != actor || a.ObjectID != op.ObjectID {
		return unknown, nil
	}
	return shareRequestObservation{Outcome: "COMMITTED", ObjectID: op.ObjectID, AccessRequestID: a.ID, Fingerprint: op.Fingerprint}, nil
}
func (s *Service) observeOriginalShareRequest(actor, product, requestID string) (shareRequestObservation, error) {
	release, err := s.beginStateCall()
	if err != nil {
		return shareRequestObservation{}, err
	}
	defer release()
	if !validAccount(actor) || product != "cloud" || !objectRequestID.MatchString(requestID) {
		return shareRequestObservation{}, ErrInvalid
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.observeOriginalShareRequestLocked(actor, product, requestID)
}
func (s *Server) originalShareRequest(w http.ResponseWriter, r *http.Request, a Session) {
	w.Header().Set("Cache-Control", "no-store")
	if !requireCloudScope(w, a, "files.read") {
		return
	}
	if r.Method == http.MethodGet {
		v, err := s.service.observeOriginalShareRequest(a.Account, a.Product, r.PathValue("request"))
		writeResult(w, v, err)
		return
	}
	var in shareRequestInput
	if !decode(w, r, &in, 4096) {
		return
	}
	v, err := s.service.createOriginalShareRequest(a.Account, a.Product, r.PathValue("request"), in)
	writeResult(w, v, err)
}
