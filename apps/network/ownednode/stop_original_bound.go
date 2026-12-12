package ownednode

// OriginalStopBoundResult is a read-only projection of a retained original.
// Its binding is consistency data, not a signature or permission to act.
type OriginalStopBoundResult struct {
	OperationID   string `json:"operationID"`
	BindingSHA256 string `json:"bindingSHA256"`
	State         string `json:"state"`
}
