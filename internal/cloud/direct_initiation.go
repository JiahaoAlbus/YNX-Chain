package cloud

import (
	"context"
	"encoding/json"
	"errors"
)

// This durable tombstone precedes provider entry. It is never a grant, a plan,
// or permission to repeat presigning; it survives ordinary data erasure.
type directInitiationOperation struct {
	Fingerprint string `json:"fingerprint"`
	UploadID    string `json:"uploadId"`
}
type directInitiationContextKey struct{}

var errDirectInitiationHeld = errors.New("original direct initiation already entered; query original operation")

// Old writers do not participate in the owner lock. Until their isolation is
// established through a real production mechanism, this capability is shut.
var ErrDirectInitiationUnavailable = errors.New("direct initiation unavailable: old writer isolation is not established")

func directInitiationKey(actor, requestID string) string {
	return hashBytes([]byte("cloud.direct.initiation/v1\x00" + actor + "\x00cloud\x00" + requestID))
}

func (s *Service) InitiateDirectUploadOnce(ctx context.Context, actor, requestID string, req CreateObjectRequest, size int64, hash string) (DirectUpload, DirectUploadPlan, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return DirectUpload{}, DirectUploadPlan{}, stateCallErr
	}
	defer releaseStateCall()
	return DirectUpload{}, DirectUploadPlan{}, ErrDirectInitiationUnavailable
}

// The candidate implementation is exercised in isolated package tests only;
// no production entry point may call it until the isolation boundary exists.
func (s *Service) initiateDirectUploadOnce(ctx context.Context, actor, requestID string, req CreateObjectRequest, size int64, hash string) (DirectUpload, DirectUploadPlan, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return DirectUpload{}, DirectUploadPlan{}, stateCallErr
	}
	defer releaseStateCall()
	if ctx == nil || !objectRequestID.MatchString(requestID) || (req.Product != "" && req.Product != "cloud") {
		return DirectUpload{}, DirectUploadPlan{}, ErrInvalid
	}
	if len(req.Content) != 0 {
		return DirectUpload{}, DirectUploadPlan{}, ErrInvalid
	}
	if req.Artifact != nil {
		raw, err := json.Marshal(req.Artifact)
		if err != nil {
			return DirectUpload{}, DirectUploadPlan{}, err
		}
		var owned Artifact
		if err = json.Unmarshal(raw, &owned); err != nil {
			return DirectUpload{}, DirectUploadPlan{}, err
		}
		req.Artifact = &owned
	}
	return s.InitiateDirectUpload(context.WithValue(ctx, directInitiationContextKey{}, requestID), actor, req, size, hash)
}

// Called with s.mu held, after normal validation and authorization, before
// calling the provider. A failure must never be followed by a provider call.
func (s *Service) reserveDirectInitiationLocked(actor, requestID string, req CreateObjectRequest, size int64, hash string) (string, error) {
	if requestID == "" {
		return "", nil
	}
	raw, err := json.Marshal(struct {
		Request CreateObjectRequest
		Size    int64
		Hash    string
	}{req, size, hash})
	if err != nil {
		return "", err
	}
	key := directInitiationKey(actor, requestID)
	fingerprint := hashBytes(raw)
	if previous, exists := s.state.DirectOperations[key]; exists {
		if previous.Fingerprint != fingerprint {
			return "", errObjectOperationConflict
		}
		return "", errDirectInitiationHeld
	}
	if s.state.DirectOperations == nil {
		s.state.DirectOperations = map[string]directInitiationOperation{}
	}
	id := newID("direct")
	s.state.DirectOperations[key] = directInitiationOperation{Fingerprint: fingerprint, UploadID: id}
	if err = s.persist("direct.prepare", actor, "", nil); err != nil {
		delete(s.state.DirectOperations, key)
		return "", err
	}
	return id, nil
}

type DirectInitiationObservation struct {
	RequestID string `json:"requestId"`
	Outcome   string `json:"outcome"`
	UploadID  string `json:"uploadId,omitempty"`
}

func (s *Service) GetDirectInitiation(actor, requestID string) (DirectInitiationObservation, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return DirectInitiationObservation{}, stateCallErr
	}
	defer releaseStateCall()
	if !validAccount(actor) || !objectRequestID.MatchString(requestID) {
		return DirectInitiationObservation{}, ErrInvalid
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.objectWriteErr != nil {
		return DirectInitiationObservation{}, s.objectWriteErr
	}
	op, ok := s.state.DirectOperations[directInitiationKey(actor, requestID)]
	if !ok {
		return DirectInitiationObservation{}, ErrNotFound
	}
	result := DirectInitiationObservation{RequestID: requestID, Outcome: "UNKNOWN"}
	if upload, ok := s.state.DirectUploads[op.UploadID]; ok && upload.Owner == actor && upload.Product == "cloud" && upload.ID == op.UploadID {
		result.Outcome = "INITIATED"
		result.UploadID = op.UploadID
	}
	return result, nil
}
