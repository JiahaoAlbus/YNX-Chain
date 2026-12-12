package cloud

import "time"

// Provider references are internal storage capabilities or paths. They are
// retained in the service snapshot, never in a client-facing multipart view.
type multipartHTTPPart struct {
	Number int    `json:"number"`
	Size   int64  `json:"size"`
	Hash   string `json:"hash"`
}

type multipartHTTPUpload struct {
	ID           string                    `json:"id"`
	Product      string                    `json:"product"`
	Owner        string                    `json:"owner"`
	ParentID     string                    `json:"parentId,omitempty"`
	Name         string                    `json:"name"`
	MIME         string                    `json:"mime"`
	Encryption   Encryption                `json:"encryption"`
	Artifact     *Artifact                 `json:"artifact,omitempty"`
	ExpectedSize int64                     `json:"expectedSize"`
	ExpectedHash string                    `json:"expectedHash"`
	Status       string                    `json:"status"`
	Parts        map[int]multipartHTTPPart `json:"parts"`
	CreatedAt    time.Time                 `json:"createdAt"`
	UpdatedAt    time.Time                 `json:"updatedAt"`
}

func publicMultipartPart(p MultipartPart) multipartHTTPPart {
	return multipartHTTPPart{Number: p.Number, Size: p.Size, Hash: p.Hash}
}

func publicMultipartUpload(u MultipartUpload) multipartHTTPUpload {
	var parts map[int]multipartHTTPPart
	if u.Parts != nil {
		parts = make(map[int]multipartHTTPPart, len(u.Parts))
		for n, p := range u.Parts {
			parts[n] = publicMultipartPart(p)
		}
	}
	return multipartHTTPUpload{ID: u.ID, Product: u.Product, Owner: u.Owner, ParentID: u.ParentID, Name: u.Name, MIME: u.MIME, Encryption: u.Encryption, Artifact: u.Artifact, ExpectedSize: u.ExpectedSize, ExpectedHash: u.ExpectedHash, Status: u.Status, Parts: parts, CreatedAt: u.CreatedAt, UpdatedAt: u.UpdatedAt}
}
