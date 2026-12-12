package cloud

import "time"

// A version's provider path remains internal to reads, restores and deletion.
type versionHTTPView struct {
	Binding               *ObjectBinding `json:"binding,omitempty"`
	RestoredFrom          int            `json:"restoredFrom,omitempty"`
	ObjectID              string         `json:"objectId"`
	Number                int            `json:"number"`
	Hash                  string         `json:"hash"`
	Size                  int64          `json:"size"`
	MIME                  string         `json:"mime"`
	Author                string         `json:"author"`
	CreatedAt             time.Time      `json:"createdAt"`
	StorageClass          StorageClass   `json:"storageClass,omitempty"`
	StorageClassVersion   int            `json:"storageClassVersion,omitempty"`
	StorageReadMode       string         `json:"storageReadMode,omitempty"`
	StorageClassUpdatedAt *time.Time     `json:"storageClassUpdatedAt,omitempty"`
}

func publicVersions(versions []Version) []versionHTTPView {
	if versions == nil {
		return nil
	}
	views := make([]versionHTTPView, 0, len(versions))
	for _, v := range versions {
		views = append(views, versionHTTPView{Binding: v.Binding, RestoredFrom: v.RestoredFrom, ObjectID: v.ObjectID, Number: v.Number, Hash: v.Hash, Size: v.Size, MIME: v.MIME, Author: v.Author, CreatedAt: v.CreatedAt, StorageClass: v.StorageClass, StorageClassVersion: v.StorageClassVersion, StorageReadMode: v.StorageReadMode, StorageClassUpdatedAt: v.StorageClassUpdatedAt})
	}
	return views
}
