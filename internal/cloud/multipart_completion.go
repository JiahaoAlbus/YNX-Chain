package cloud

import (
	"net/http"
	"regexp"
	"strconv"
)

type multipartCompletionContextKey struct{}
type multipartCompletionRequestKey struct{}

var multipartUploadID = regexp.MustCompile(`^upload_[0-9a-f]{24}$`)

func multipartCompletionKey(actor, id string) string {
	return "multipart:" + hashBytes([]byte("cloud.multipart.complete/v1\x00"+actor+"\x00cloud\x00"+id))
}

// GetMultipartCompletion only reports a binding made in the original object
// snapshot. Old unbound uploads and a fenced publication remain UNKNOWN.
func (s *Service) GetMultipartCompletion(actor, id string) (ObjectOperationObservation, error) {
	release, err := s.beginStateCall()
	if err != nil {
		return ObjectOperationObservation{}, err
	}
	defer release()
	if !validAccount(actor) || !multipartUploadID.MatchString(id) {
		return ObjectOperationObservation{}, ErrInvalid
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	unknown := ObjectOperationObservation{Outcome: "UNKNOWN"}
	if s.objectWriteErr != nil {
		return unknown, nil
	}
	op, ok := s.state.ObjectOperations[multipartCompletionKey(actor, id)]
	if !ok {
		return unknown, nil
	}
	if op.Fingerprint != "multipart.complete/v1" || op.ObjectID == "" || op.Kind != KindFile {
		return unknown, nil
	}
	obj, exists := s.state.Objects[op.ObjectID]
	if exists && (obj.Owner != actor || obj.Product != "cloud" || obj.Kind != KindFile) {
		return unknown, nil
	}
	var selection *ObjectMutationSelection
	if op.Selection != nil {
		copy := *op.Selection
		if copy.Action != "multipart-complete" || copy.ObjectID != id || copy.TargetSHA256 == "" || copy.ExpectedRevision == "" {
			return unknown, nil
		}
		if exists {
			versions := s.state.Versions[obj.ID]
			if len(versions) == 0 || versions[0].Hash != copy.TargetSHA256 || strconv.FormatInt(versions[0].Size, 10) != copy.ExpectedRevision {
				return unknown, nil
			}
		}
		selection = &copy
	}
	return ObjectOperationObservation{Outcome: "COMMITTED", ObjectID: op.ObjectID, Version: 1, Kind: KindFile, ParentID: op.ParentID, Deleted: !exists, Selection: selection}, nil
}

func (s *Server) getMultipartCompletion(w http.ResponseWriter, r *http.Request, session Session) {
	if !requireCloudScope(w, session, "files.write") {
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	v, err := s.service.GetMultipartCompletion(session.Account, r.PathValue("upload"))
	writeResult(w, v, err)
}

func (s *Server) completeMultipartOriginal(w http.ResponseWriter, r *http.Request, session Session) {
	if !requireCloudScope(w, session, "files.write") {
		return
	}
	var req struct {
		Parts []int `json:"parts"`
	}
	if !decode(w, r, &req, 16<<10) {
		return
	}
	_, err := s.service.completeMultipartOriginal(r.Context(), session.Account, r.PathValue("upload"), r.PathValue("request"), req.Parts)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	v, err := s.service.GetMultipartCompletion(session.Account, r.PathValue("upload"))
	writeResult(w, v, err)
}
