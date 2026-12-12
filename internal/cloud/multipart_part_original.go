package cloud

import (
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
)

type multipartPartObservation struct {
	Outcome     string                   `json:"outcome"`
	CloudRecord string                   `json:"cloudRecord,omitempty"`
	Selection   *ObjectMutationSelection `json:"selection,omitempty"`
}

func (s *Service) multipartPartUnresolvedForUploadLocked(id string) bool {
	for _, op := range s.state.ObjectOperations {
		if strings.HasPrefix(op.Fingerprint, "multipart.part.entered/v1:") && op.Selection != nil && op.Selection.Action == "multipart-part" && op.ObjectID == id {
			return true
		}
	}
	return false
}

func (s *Service) observeMultipartPartOriginal(actor, product, requestID string) (multipartPartObservation, error) {
	release, err := s.beginStateCall()
	if err != nil {
		return multipartPartObservation{}, err
	}
	defer release()
	if !validAccount(actor) || product != "cloud" || !objectRequestID.MatchString(requestID) {
		return multipartPartObservation{}, ErrInvalid
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	unknown := multipartPartObservation{Outcome: "UNKNOWN"}
	if s.objectWriteErr != nil {
		return unknown, nil
	}
	op, ok := s.state.ObjectOperations[objectOperationKey(actor, product, requestID)]
	if !ok {
		return unknown, nil
	}
	if op.Selection == nil || op.Selection.Action != "multipart-part" || op.Selection.ObjectID != op.ObjectID || !multipartUploadID.MatchString(op.ObjectID) {
		return multipartPartObservation{}, errObjectOperationConflict
	}
	selection := op.Selection
	number, numberErr := strconv.Atoi(selection.ExpectedRevision)
	_, hashErr := hex.DecodeString(selection.TargetSHA256)
	if numberErr != nil || number < 1 || number > MaxMultipartParts || strconv.Itoa(number) != selection.ExpectedRevision || selection.HistoricalVersion < 1 || selection.HistoricalVersion > MaxUploadBytes || len(selection.TargetSHA256) != 64 || hashErr != nil || strings.ToLower(selection.TargetSHA256) != selection.TargetSHA256 || selection.ContentBinding != nil || selection.Allow != nil || selection.TokenSHA256 != "" || selection.Role != "" || selection.ExpiresAt != "" {
		return unknown, nil
	}
	if op.ParentID != "" {
		p, e := s.require(actor, op.ParentID, 2)
		if e != nil || p.Kind != KindFolder || p.Product != product || !s.objectVisibleInTreeLocked(p) {
			return multipartPartObservation{}, ErrDenied
		}
	}
	if u, exists := s.state.MultipartUploads[op.ObjectID]; exists && (u.Owner != actor || u.Product != product || u.ParentID != op.ParentID) {
		return unknown, nil
	}
	raw, e := json.Marshal(op.Selection)
	if e != nil {
		return unknown, nil
	}
	if op.Fingerprint == "multipart.part.entered/v1:"+hashBytes(raw) {
		// This is the durable Cloud pre-dispatch record only. It proves neither
		// provider admission nor provider completion or non-execution.
		copy := *op.Selection
		return multipartPartObservation{Outcome: "UNKNOWN", CloudRecord: "INTENT_RECORDED", Selection: &copy}, nil
	}
	if op.Fingerprint != "multipart.part.committed/v1:"+hashBytes(raw) {
		return unknown, nil
	}
	copy := *op.Selection
	return multipartPartObservation{Outcome: "COMMITTED", Selection: &copy}, nil
}

func (s *Server) observeMultipartPartOriginal(w http.ResponseWriter, r *http.Request, session Session) {
	if !requireCloudScope(w, session, "files.write") {
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	v, err := s.service.observeMultipartPartOriginal(session.Account, session.Product, r.PathValue("request"))
	writeResult(w, v, err)
}

func (s *Server) putMultipartPartOriginal(w http.ResponseWriter, r *http.Request, session Session) {
	if !requireCloudScope(w, session, "files.write") {
		return
	}
	n, err := strconv.Atoi(r.PathValue("part"))
	if err != nil {
		writeError(w, 400, "invalid part number")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, MaxUploadBytes)
	body, err := io.ReadAll(r.Body)
	if err != nil {
		writeError(w, 413, "multipart part exceeds bound")
		return
	}
	_, err = s.service.putMultipartPartOriginal(r.Context(), session.Account, r.PathValue("upload"), r.PathValue("request"), n, body, strings.ToLower(strings.TrimSpace(r.Header.Get("X-Content-SHA256"))))
	if err != nil {
		writeServiceError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	v, err := s.service.observeMultipartPartOriginal(session.Account, session.Product, r.PathValue("request"))
	writeResult(w, v, err)
}
