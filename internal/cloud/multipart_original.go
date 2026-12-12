package cloud

import (
	"encoding/json"
	"net/http"
	"strings"
)

func multipartOriginalFingerprint(req CreateObjectRequest, size int64, hash string) (string, error) {
	raw, err := json.Marshal(struct {
		Request      CreateObjectRequest
		ExpectedSize int64
		ExpectedHash string
	}{req, size, hash})
	if err != nil {
		return "", err
	}
	return "multipart.initiate/v1:" + hashBytes(raw), nil
}

type multipartOriginalObservation struct {
	Outcome              string                      `json:"outcome"`
	UploadID             string                      `json:"uploadId,omitempty"`
	SelectionFingerprint string                      `json:"selectionFingerprint,omitempty"`
	Upload               *multipartOriginalSelection `json:"upload,omitempty"`
}

type multipartOriginalSelection struct {
	ID           string     `json:"id"`
	Product      string     `json:"product"`
	ParentID     string     `json:"parentId,omitempty"`
	Name         string     `json:"name"`
	MIME         string     `json:"mime"`
	Encryption   Encryption `json:"encryption"`
	Artifact     *Artifact  `json:"artifact,omitempty"`
	ExpectedSize int64      `json:"expectedSize"`
	ExpectedHash string     `json:"expectedHash"`
	Status       string     `json:"status"`
}

// A missing ledger entry is not proof of non-entry: the caller must retain the
// original request and never turn this observation into permission to replay.
func (s *Service) observeMultipartOriginal(actor, product, requestID string) (multipartOriginalObservation, error) {
	release, err := s.beginStateCall()
	if err != nil {
		return multipartOriginalObservation{}, err
	}
	defer release()
	if !validAccount(actor) || product != "cloud" || !objectRequestID.MatchString(requestID) {
		return multipartOriginalObservation{}, ErrInvalid
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	unknown := multipartOriginalObservation{Outcome: "UNKNOWN"}
	if s.objectWriteErr != nil {
		return unknown, nil
	}
	op, ok := s.state.ObjectOperations[objectOperationKey(actor, product, requestID)]
	if !ok {
		return unknown, nil
	}
	if !strings.HasPrefix(op.Fingerprint, "multipart.initiate/v1:") || len(op.Fingerprint) != len("multipart.initiate/v1:")+64 || !multipartUploadID.MatchString(op.ObjectID) {
		return multipartOriginalObservation{}, errObjectOperationConflict
	}
	if op.ParentID != "" {
		p, e := s.require(actor, op.ParentID, 2)
		if e != nil || p.Kind != KindFolder || p.Product != product || !s.objectVisibleInTreeLocked(p) {
			return multipartOriginalObservation{}, ErrDenied
		}
	}
	u, exists := s.state.MultipartUploads[op.ObjectID]
	if !exists {
		return multipartOriginalObservation{Outcome: "UNAVAILABLE", UploadID: op.ObjectID, SelectionFingerprint: op.Fingerprint}, nil
	}
	if u.Owner != actor || u.Product != product || u.ParentID != op.ParentID {
		return unknown, nil
	}
	fingerprint, err := multipartOriginalFingerprint(CreateObjectRequest{Product: u.Product, ParentID: u.ParentID, Kind: KindFile, Name: u.Name, MIME: u.MIME, Encryption: u.Encryption, Artifact: u.Artifact}, u.ExpectedSize, u.ExpectedHash)
	if err != nil || fingerprint != op.Fingerprint {
		return unknown, nil
	}
	owned := copyMultipartView(u)
	view := multipartOriginalSelection{ID: owned.ID, Product: owned.Product, ParentID: owned.ParentID, Name: owned.Name, MIME: owned.MIME, Encryption: owned.Encryption, Artifact: owned.Artifact, ExpectedSize: owned.ExpectedSize, ExpectedHash: owned.ExpectedHash, Status: owned.Status}
	return multipartOriginalObservation{Outcome: "COMMITTED", UploadID: u.ID, Upload: &view}, nil
}

func (s *Server) observeMultipartOriginal(w http.ResponseWriter, r *http.Request, session Session) {
	if !requireCloudScope(w, session, "files.write") {
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	v, err := s.service.observeMultipartOriginal(session.Account, session.Product, r.PathValue("request"))
	writeResult(w, v, err)
}

func (s *Server) initiateMultipartOriginal(w http.ResponseWriter, r *http.Request, session Session) {
	if !requireCloudScope(w, session, "files.write") {
		return
	}
	var req struct {
		ParentID     string     `json:"parentId"`
		Name         string     `json:"name"`
		MIME         string     `json:"mime"`
		Encryption   Encryption `json:"encryption"`
		Artifact     *Artifact  `json:"artifact"`
		ExpectedSize int64      `json:"expectedSize"`
		ExpectedHash string     `json:"expectedHash"`
	}
	if !decode(w, r, &req, 32<<10) {
		return
	}
	if err := r.Context().Err(); err != nil {
		writeServiceError(w, err)
		return
	}
	_, err := s.service.initiateMultipartOriginal(session.Account, r.PathValue("request"), CreateObjectRequest{Product: session.Product, ParentID: req.ParentID, Kind: KindFile, Name: req.Name, MIME: req.MIME, Encryption: req.Encryption, Artifact: req.Artifact}, req.ExpectedSize, req.ExpectedHash)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	v, err := s.service.observeMultipartOriginal(session.Account, session.Product, r.PathValue("request"))
	writeResult(w, v, err)
}
