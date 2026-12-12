package cloud

import "time"

// Transition status and evidence are public to the existing authorized caller;
// source and result provider references remain internal.
type lifecycleHTTPView struct {
	ID               string       `json:"id"`
	Product          string       `json:"product"`
	Owner            string       `json:"owner"`
	ObjectID         string       `json:"objectId"`
	Version          int          `json:"version"`
	Hash             string       `json:"hash"`
	From             StorageClass `json:"from"`
	To               StorageClass `json:"to"`
	CopyRequired     bool         `json:"copyRequired"`
	Status           string       `json:"status"`
	ReadMode         string       `json:"readMode,omitempty"`
	ProviderEvidence string       `json:"providerEvidence,omitempty"`
	Attempts         int          `json:"attempts"`
	RequestedAt      time.Time    `json:"requestedAt"`
	UpdatedAt        time.Time    `json:"updatedAt"`
	LastError        string       `json:"lastError,omitempty"`
}

func publicLifecycleTransition(t StorageTransition) lifecycleHTTPView {
	return lifecycleHTTPView{ID: t.ID, Product: t.Product, Owner: t.Owner, ObjectID: t.ObjectID, Version: t.Version, Hash: t.Hash, From: t.From, To: t.To, CopyRequired: t.CopyRequired, Status: t.Status, ReadMode: t.ReadMode, ProviderEvidence: t.ProviderEvidence, Attempts: t.Attempts, RequestedAt: t.RequestedAt, UpdatedAt: t.UpdatedAt, LastError: t.LastError}
}

func publicLifecycleTransitions(values []StorageTransition) []lifecycleHTTPView {
	if values == nil {
		return nil
	}
	out := make([]lifecycleHTTPView, 0, len(values))
	for _, value := range values {
		out = append(out, publicLifecycleTransition(value))
	}
	return out
}
