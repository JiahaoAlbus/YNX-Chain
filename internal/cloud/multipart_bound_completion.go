package cloud

import (
	"encoding/json"
	"net/http"
	"strconv"
)

type multipartBoundPart struct {
	Number    int    `json:"number"`
	RequestID string `json:"requestId"`
}

// Caller holds s.mu. A historical part receipt is insufficient by itself:
// the currently selected part must still be the same committed original.
func (s *Service) validateMultipartBoundPartsLocked(actor, id string, u MultipartUpload, parts []multipartBoundPart) ([]int, string, error) {
	if len(parts) == 0 || len(parts) > MaxMultipartParts || len(parts) != len(u.Parts) {
		return nil, "", ErrInvalid
	}
	ordered := make([]int, 0, len(parts))
	last := 0
	for _, entry := range parts {
		if entry.Number <= last || !objectRequestID.MatchString(entry.RequestID) {
			return nil, "", ErrInvalid
		}
		part, ok := u.Parts[entry.Number]
		if !ok {
			return nil, "", errObjectOperationConflict
		}
		op, ok := s.state.ObjectOperations[objectOperationKey(actor, "cloud", entry.RequestID)]
		if !ok || op.Selection == nil || op.ObjectID != id || op.ParentID != u.ParentID || part.OriginalRequestID != entry.RequestID {
			return nil, "", errObjectOperationConflict
		}
		selection := op.Selection
		raw, err := json.Marshal(selection)
		if err != nil {
			return nil, "", err
		}
		if op.Fingerprint != "multipart.part.committed/v1:"+hashBytes(raw) || selection.Action != "multipart-part" || selection.ObjectID != id || selection.ExpectedRevision != strconv.Itoa(entry.Number) || selection.HistoricalVersion != int(part.Size) || selection.TargetSHA256 != part.Hash || selection.ContentBinding != nil || selection.Allow != nil || selection.TokenSHA256 != "" || selection.Role != "" || selection.ExpiresAt != "" {
			return nil, "", errObjectOperationConflict
		}
		ordered = append(ordered, entry.Number)
		last = entry.Number
	}
	raw, err := json.Marshal(parts)
	if err != nil {
		return nil, "", err
	}
	return ordered, hashBytes(raw), nil
}
func (s *Server) completeMultipartBound(w http.ResponseWriter, r *http.Request, session Session) {
	if !requireCloudScope(w, session, "files.write") {
		return
	}
	var req struct {
		Parts []multipartBoundPart `json:"parts"`
	}
	if !decode(w, r, &req, 48<<10) {
		return
	}
	if len(req.Parts) == 0 || len(req.Parts) > MaxMultipartParts {
		writeServiceError(w, ErrInvalid)
		return
	}
	ordered := make([]int, len(req.Parts))
	for i, p := range req.Parts {
		ordered[i] = p.Number
	}
	_, err := s.service.completeMultipartWithBindings(r.Context(), session.Account, r.PathValue("upload"), r.PathValue("request"), ordered, req.Parts)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	v, err := s.service.GetMultipartCompletion(session.Account, r.PathValue("upload"))
	writeResult(w, v, err)
}
