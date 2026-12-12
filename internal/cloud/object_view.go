package cloud

func detachedArtifact(a *Artifact) *Artifact {
	if a == nil {
		return nil
	}
	copy := *a
	if a.RetentionEnds != nil {
		at := *a.RetentionEnds
		copy.RetentionEnds = &at
	}
	return &copy
}

func detachedAccessRequest(r AccessRequest) AccessRequest {
	if r.DecidedAt != nil {
		at := *r.DecidedAt
		r.DecidedAt = &at
	}
	return r
}

// Returned object and version DATA must not retain pointers into the
// authoritative snapshot or the caller's mutable request.
func detachedObject(o Object) Object {
	if o.Binding != nil {
		binding := *o.Binding
		o.Binding = &binding
	}
	if o.TrashedAt != nil {
		at := *o.TrashedAt
		o.TrashedAt = &at
	}
	if o.StorageClassUpdatedAt != nil {
		at := *o.StorageClassUpdatedAt
		o.StorageClassUpdatedAt = &at
	}
	o.Artifact = detachedArtifact(o.Artifact)
	return o
}

func detachedVersion(v Version) Version {
	if v.Binding != nil {
		binding := *v.Binding
		v.Binding = &binding
	}
	if v.StorageClassUpdatedAt != nil {
		at := *v.StorageClassUpdatedAt
		v.StorageClassUpdatedAt = &at
	}
	return v
}

func detachedDirectUpload(u DirectUpload) DirectUpload {
	u.Artifact = detachedArtifact(u.Artifact)
	return u
}
