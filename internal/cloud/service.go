package cloud

import (
	"archive/zip"
	"bytes"
	"container/heap"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

var (
	ErrInvalid                 = errors.New("invalid request")
	ErrDenied                  = errors.New("permission denied")
	ErrNotFound                = errors.New("object not found")
	ErrOriginalServiceIdentity = errors.New("cloud service is not the original instance")
	ErrProviderDeletionUnknown = errors.New("provider deletion outcome is unknown")
	// A provider may return this only when it knows deletion did not start.
	ErrProviderDeletionNotApplied = errors.New("provider deletion was not applied")
	ErrListSnapshotChanged        = errors.New("file listing changed; refresh the folder")
)

type Config struct {
	StatePath string
	// RequireExistingState prevents initialization of an absent selected
	// original and refuses automatic migration of its older schema.
	RequireExistingState bool
	ObjectDir            string
	QuotaBytes           int64
	Scanner              Scanner
	WalletVerifier       WalletVerifier
	AIProvider           AIProvider
	ObjectStore          ObjectStore
	TrustSink            TrustSink
	ReleaseCommit        string
	ReleaseVersion       string
	ExitMode             bool
	TelemetryPath        string
	ownedTelemetry       bool
	Now                  func() time.Time
	stateDirectorySync   func(string) error
	stateOwner           *cloudDataOwner
}

type DeletionPendingError struct{ Count int }

func (e DeletionPendingError) Error() string {
	return fmt.Sprintf("logical deletion completed; %d physical blob deletion(s) pending provider recovery", e.Count)
}

type Service struct {
	self                     *Service
	stateOwner               *cloudDataOwner
	ownerCloseMu             sync.Mutex
	mu                       sync.Mutex
	cfg                      Config
	state                    persistentState
	cancels                  map[string]context.CancelFunc
	lifecycleActive          map[string]bool
	objectWriteErr           error
	objectPending            *objectPendingCommit
	objectCommittedIntegrity string
	objectCommittedSnapshot  []byte
	blobWrites               map[string]int
	blobDeletes              map[string]bool
	aiMu                     sync.Mutex
	aiRetired                bool
	aiActive                 int
	aiDrained                chan struct{}
	aiDrainClosed            bool
	aiOwnedCancels           map[string]context.CancelFunc
	stateCallMu              sync.Mutex
	stateCallsRetired        bool
	stateCallsActive         int
	stateCallsDrained        chan struct{}
	stateCallsDrainClosed    bool
}

func New(cfg Config) (*Service, error) {
	if strings.TrimSpace(cfg.StatePath) == "" {
		return nil, errors.New("cloud state path is required")
	}
	if commit := strings.TrimSpace(cfg.ReleaseCommit); commit != "" {
		decoded, err := hex.DecodeString(commit)
		if err != nil || len(decoded) != 20 || commit != strings.ToLower(commit) {
			return nil, errors.New("YNX_RELEASE_COMMIT must be an exact lowercase 40-hex Git SHA")
		}
	}
	absoluteState, err := filepath.Abs(cfg.StatePath)
	if err != nil {
		return nil, err
	}
	cfg.StatePath = filepath.Clean(absoluteState)
	if cfg.ObjectDir == "" {
		cfg.ObjectDir = filepath.Join(filepath.Dir(cfg.StatePath), "objects")
	}
	if cfg.TelemetryPath == "" {
		cfg.TelemetryPath = filepath.Join(filepath.Dir(cfg.StatePath), ownedTelemetryDirFor(filepath.Base(cfg.StatePath)), "telemetry.json")
		cfg.ownedTelemetry = true
	}
	if cfg.QuotaBytes <= 0 {
		cfg.QuotaBytes = 64 << 20
	}
	if cfg.Scanner == nil {
		cfg.Scanner = BoundedScanner{}
	}
	if cfg.WalletVerifier == nil {
		cfg.WalletVerifier = UnavailableWalletVerifier{}
	}
	if cfg.AIProvider == nil {
		cfg.AIProvider = UnavailableAIProvider{}
	}
	if cfg.ObjectStore == nil {
		cfg.ObjectStore = LocalObjectStore{Root: cfg.ObjectDir}
	}
	if prior, ok := cfg.ObjectStore.(ownedLocalObjectStore); ok {
		cfg.ObjectStore = prior.local
	}
	if cfg.TrustSink == nil {
		cfg.TrustSink = LocalAuditTrustSink{}
	}
	if cfg.Now == nil {
		cfg.Now = func() time.Time { return time.Now().UTC() }
	}
	published := false
	autoOwner := false
	if cfg.stateOwner == nil {
		dir := filepath.Dir(cfg.StatePath)
		if _, statErr := os.Lstat(dir); statErr == nil {
			// Refuse an ambiguous old directory under a read-only owner before
			// creating any writable sidecar. The held writer rechecks below.
			preflight, preErr := acquireReadOnlyCloudDataOwner(dir)
			if preErr != nil {
				return nil, preErr
			}
			preErr = verifyLegacyStateAmbiguity(preflight, filepath.Base(cfg.StatePath))
			closeErr := preflight.Close()
			if preErr != nil || closeErr != nil {
				return nil, errors.Join(preErr, closeErr)
			}
		} else if !errors.Is(statErr, os.ErrNotExist) {
			return nil, statErr
		}
		if !cfg.RequireExistingState {
			if err := os.MkdirAll(filepath.Dir(dir), 0700); err != nil {
				return nil, err
			}
		}
		owner, err := acquireCloudDataOwner(dir)
		if err != nil {
			return nil, err
		}
		cfg.stateOwner = owner
		autoOwner = true
		defer func() {
			if !published {
				_ = owner.Close()
			}
		}()
		if owner.bound == nil {
			if cfg.RequireExistingState {
				return nil, os.ErrNotExist
			}
			if err = os.Mkdir(dir, 0700); err != nil && !errors.Is(err, os.ErrExist) {
				return nil, err
			}
			if err = owner.bind(); err != nil {
				return nil, err
			}
		}
	}
	if cfg.stateOwner != nil {
		if err := cfg.stateOwner.claim(); err != nil {
			return nil, err
		}
		defer func() {
			if !published && !autoOwner {
				cfg.stateOwner.claimed.Store(false)
			}
		}()
	}
	service := &Service{cfg: cfg, stateOwner: cfg.stateOwner, cancels: map[string]context.CancelFunc{}, lifecycleActive: map[string]bool{}, aiDrained: make(chan struct{})}
	service.self = service
	if local, ok := service.cfg.ObjectStore.(LocalObjectStore); ok && service.stateOwner != nil {
		root, rootErr := filepath.Abs(local.Root)
		if rootErr != nil {
			return nil, rootErr
		}
		root = filepath.Clean(root)
		if filepath.Dir(root) == filepath.Dir(cfg.StatePath) && filepath.Base(root) != "." {
			local.Root = root
			service.cfg.ObjectStore = ownedLocalObjectStore{local: local, owner: service.stateOwner}
		}
	}
	if autoOwner {
		// Do not expose a consumed owner when internal callers reuse config.
		service.cfg.stateOwner = nil
	}
	if service.stateOwner != nil {
		if err := verifyLegacyStateAmbiguity(service.stateOwner, filepath.Base(service.cfg.StatePath)); err != nil {
			return nil, err
		}
		if service.cfg.ownedTelemetry {
			if err := refuseUnclassifiedLegacyTelemetry(service.stateOwner, filepath.Base(service.cfg.StatePath)); err != nil {
				return nil, err
			}
		}
	}
	var state persistentState
	if service.stateOwner != nil {
		state, err = service.loadCurrentState()
		if errors.Is(err, os.ErrNotExist) && !cfg.RequireExistingState {
			state, err = newState(), nil
		}
	} else {
		state, err = loadState(cfg.StatePath)
	}
	if err != nil {
		return nil, err
	}
	service.state = state
	if service.state.IntegrityHash == "" {
		if service.stateOwner == nil {
			err = saveState(cfg.StatePath, &service.state)
		} else {
			err = service.initializeOwnedEmptyState()
		}
		if err != nil {
			return nil, err
		}
	}
	if err := service.initializeObjectCommitJournal(); err != nil {
		service.objectWriteErr = errors.Join(errObjectCommitUnknown, err)
	}
	recovered := false
	for id, job := range service.state.AIJobs {
		if service.objectWriteErr == nil && (job.Status == "queued" || job.Status == "running") {
			job.Status = "failed"
			job.Error = "AI job was interrupted by service restart; retry requires fresh context consent"
			service.state.AIJobs[id] = job
			recovered = true
		}
	}
	if recovered {
		if err := service.persist("service.recovery", "", "", nil); err != nil {
			return nil, err
		}
	}
	published = true
	return service, nil
}

func newID(prefix string) string {
	b := make([]byte, 12)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return prefix + "_" + hex.EncodeToString(b)
}

func hashBytes(b []byte) string { h := sha256.Sum256(b); return hex.EncodeToString(h[:]) }

func validAccount(v string) bool { return strings.HasPrefix(v, "ynx1") && len(v) >= 20 && len(v) <= 96 }

func usageKey(owner, product string) string { return owner + "\x00" + product }

func (s *Service) settleStorageLocked(owner, product string) UsageCounters {
	if s.objectWriteErr != nil {
		return s.state.Usage[usageKey(owner, product)]
	}
	key := usageKey(owner, product)
	usage := s.state.Usage[key]
	now := s.cfg.Now()
	usage.Owner = owner
	usage.Product = product
	if usage.StorageMeteredAt.IsZero() {
		usage.StorageMeteredAt = now
		usage.StorageCoverageStarts = now
	} else if elapsed := now.Sub(usage.StorageMeteredAt); elapsed >= time.Second {
		seconds := int64(elapsed / time.Second)
		bytes := s.usedLockedProduct(owner, product)
		if bytes > 0 && seconds <= (int64(^uint64(0)>>1)-usage.StorageByteSeconds)/bytes {
			usage.StorageByteSeconds += bytes * seconds
		}
		usage.StorageMeteredAt = usage.StorageMeteredAt.Add(time.Duration(seconds) * time.Second)
	}
	usage.UpdatedAt = now
	s.state.Usage[key] = usage
	return usage
}

func (s *Service) meterLocked(owner, product string, ingress, egress, scan, aiUnits, aiJobs int64) {
	if s.objectWriteErr != nil {
		return
	}
	key := usageKey(owner, product)
	usage := s.settleStorageLocked(owner, product)
	usage.Owner = owner
	usage.Product = product
	usage.IngressBytes += ingress
	usage.EgressBytes += egress
	usage.ScanBytes += scan
	usage.AIInputUnits += aiUnits
	usage.AIJobs += aiJobs
	usage.UpdatedAt = s.cfg.Now()
	s.state.Usage[key] = usage
}

func (s *Service) persist(action, actor, objectID string, details map[string]any) error {
	if s.objectWriteErr != nil {
		return s.objectWriteErr
	}
	if details == nil {
		details = map[string]any{}
	}
	if _, exists := details["product"]; !exists {
		if object, ok := s.state.Objects[objectID]; ok {
			details["product"] = object.Product
		}
	}
	event := AuditEvent{ID: newID("audit"), Actor: actor, Action: action, ObjectID: objectID, At: s.cfg.Now(), Details: detachedAuditDetails(details)}
	s.state.Audit = append(s.state.Audit, event)
	if len(s.state.Audit) > 5000 {
		s.state.Audit = append([]AuditEvent(nil), s.state.Audit[len(s.state.Audit)-5000:]...)
	}
	if err := s.saveObjectSnapshotLocked(); err != nil {
		if errors.Is(err, errObjectCommitUnknown) {
			return s.freezeObjectCommitLocked(action, actor, objectID, err)
		}
		return err
	}
	trust := TrustEvent{Actor: actor, Action: action, ObjectID: objectID, At: event.At, Details: detachedAuditDetails(details)}
	if object, ok := s.state.Objects[objectID]; ok {
		trust.Hash = object.Hash
	}
	go func() { _ = s.cfg.TrustSink.Record(context.Background(), trust) }()
	return nil
}

func objectStorageScope(actor, product string) string {
	return hashBytes([]byte("YNX_CLOUD_OBJECT_SCOPE_V1\x00" + product + "\x00" + actor))
}

func (s *Service) putObjectBlob(ctx context.Context, actor, product, hash string, body []byte) (string, error) {
	if scoped, ok := s.cfg.ObjectStore.(ScopedObjectStore); ok {
		return scoped.PutScoped(ctx, objectStorageScope(actor, product), hash, body)
	}
	return s.cfg.ObjectStore.Put(ctx, hash, body)
}

// These counters are protected by s.mu and cover only the same content hash.
func (s *Service) beginBlobWriteLocked(hash string) error {
	if s.blobDeletes[hash] || s.storageHashUnresolvedLocked(hash) {
		return ErrInvalid
	}
	if s.blobWrites == nil {
		s.blobWrites = map[string]int{}
	}
	s.blobWrites[hash]++
	return nil
}

func (s *Service) endBlobWrite(hash string) {
	s.mu.Lock()
	s.blobWrites[hash]--
	if s.blobWrites[hash] == 0 {
		delete(s.blobWrites, hash)
	}
	s.mu.Unlock()
}

func (s *Service) blobReferencedLocked(ref, hash, excludingDirect string) bool {
	for _, versions := range s.state.Versions {
		for _, v := range versions {
			if v.BlobPath == ref && v.Hash == hash {
				return true
			}
		}
	}
	for _, upload := range s.state.MultipartUploads {
		for _, part := range upload.Parts {
			if part.Ref == ref && part.Hash == hash {
				return true
			}
		}
	}
	for id, upload := range s.state.DirectUploads {
		if id != excludingDirect && upload.Status != "canceled" && upload.ProviderRef == ref && upload.ExpectedHash == hash {
			return true
		}
	}
	return false
}

func (s *Service) role(actor string, obj Object) string {
	if actor == obj.Owner {
		return "owner"
	}
	now := s.cfg.Now()
	current := obj
	visited := map[string]bool{}
	for {
		if visited[current.ID] {
			return ""
		}
		visited[current.ID] = true
		if current.Owner == actor {
			return "owner"
		}
		best := ""
		for _, g := range s.state.Grants {
			if g.ObjectID != current.ID || g.Principal != actor || g.RevokedAt != nil || (g.ExpiresAt != nil && !g.ExpiresAt.After(now)) {
				continue
			}
			if g.Role == "denied" {
				return ""
			}
			if rank(g.Role) > rank(best) {
				best = g.Role
			}
		}
		if best != "" {
			return best
		}
		if current.ParentID == "" {
			break
		}
		parent, ok := s.state.Objects[current.ParentID]
		if !ok || parent.Kind != KindFolder || parent.Product != obj.Product {
			break
		}
		current = parent
	}
	return ""
}

// Public sharing and new writes must not bypass a trashed ancestor or a
// malformed cross-product/cyclic parent chain. No ownership is reassigned.
func (s *Service) objectVisibleInTreeLocked(obj Object) bool {
	seen := map[string]bool{}
	for {
		if seen[obj.ID] || obj.TrashedAt != nil {
			return false
		}
		seen[obj.ID] = true
		if obj.ParentID == "" {
			return true
		}
		parent, ok := s.state.Objects[obj.ParentID]
		if !ok || parent.Kind != KindFolder || parent.Product != obj.Product {
			return false
		}
		obj = parent
	}
}

func rank(role string) int {
	switch role {
	case "owner":
		return 3
	case "editor":
		return 2
	case "viewer":
		return 1
	}
	return 0
}

func (s *Service) require(actor, id string, minimum int) (Object, error) {
	product := ""
	if existing, ok := s.state.Objects[id]; ok {
		product = existing.Product
	}
	if err := s.pendingErasePrepareProductLocked(product); err != nil {
		return Object{}, err
	}
	if err := s.pendingPermanentDeleteObjectLocked(id); err != nil {
		return Object{}, err
	}
	obj, ok := s.state.Objects[id]
	if !ok {
		return Object{}, ErrNotFound
	}
	if err := s.pendingACLObjectReadLocked(actor, obj); err != nil {
		return Object{}, err
	}
	if rank(s.role(actor, obj)) < minimum {
		return Object{}, ErrDenied
	}
	if err := s.pendingLifecycleObjectReadLocked(id); err != nil {
		return Object{}, err
	}
	return detachedObject(obj), nil
}

// The product check and authorization execute under the same service lock.
// Empty product preserves the existing direct Go caller contract.
func (s *Service) requireInProduct(actor, product, id string, minimum int) (Object, error) {
	if product != "" && product != "cloud" && product != "docs" {
		return Object{}, ErrDenied
	}
	if err := s.pendingPermanentDeleteObjectLocked(id); err != nil {
		return Object{}, err
	}
	selectionProduct := product
	if selectionProduct == "" {
		if candidate, ok := s.state.Objects[id]; ok {
			selectionProduct = candidate.Product
		}
	}
	if err := s.pendingErasePrepareProductLocked(selectionProduct); err != nil {
		return Object{}, err
	}
	obj, ok := s.state.Objects[id]
	if !ok || (product != "" && obj.Product != product) {
		return Object{}, ErrNotFound
	}
	return s.require(actor, id, minimum)
}

func validateName(name string) error {
	name = strings.TrimSpace(name)
	if name == "" || len(name) > 180 || strings.ContainsAny(name, "\x00/\\") {
		return ErrInvalid
	}
	return nil
}

func validateArtifact(a *Artifact, now time.Time) error {
	if a == nil {
		return nil
	}
	valid := map[string]bool{"dataset": true, "strategy": true, "model": true, "build": true, "backtest": true, "experiment": true, "checkpoint": true, "media-source": true, "document-export": true, "audit-archive": true}
	if !valid[a.Type] || strings.TrimSpace(a.Product) == "" || len(a.Product) > 64 || (a.Retention != "standard" && a.Retention != "legal-hold" && a.Retention != "ephemeral") {
		return ErrInvalid
	}
	if a.Retention == "legal-hold" && a.RetentionEnds != nil {
		return errors.New("legal hold cannot declare an automatic expiry")
	}
	if a.Retention == "ephemeral" && a.RetentionEnds == nil {
		return errors.New("ephemeral retention requires a future expiry")
	}
	if a.RetentionEnds != nil && !a.RetentionEnds.After(now) {
		return errors.New("retention expiry must be in the future")
	}
	return nil
}

func normalizeObjectProduct(product string, kind ObjectKind) (string, error) {
	if product == "" {
		if kind == KindDoc {
			return "docs", nil
		}
		return "cloud", nil
	}
	if product == "cloud" && (kind == KindFile || kind == KindFolder) {
		return product, nil
	}
	if product == "docs" && kind == KindDoc {
		return product, nil
	}
	return "", ErrInvalid
}

func (s *Service) Create(ctx context.Context, actor string, req CreateObjectRequest) (Object, error) {
	req.Artifact = detachedArtifact(req.Artifact)
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return Object{}, stateCallErr
	}
	defer releaseStateCall()
	if err := s.objectWriteFence(); err != nil {
		return Object{}, err
	}
	if ctx == nil {
		return Object{}, ErrInvalid
	}
	if err := ctx.Err(); err != nil {
		return Object{}, err
	}
	if !validAccount(actor) || validateName(req.Name) != nil {
		return Object{}, ErrInvalid
	}
	if err := validateArtifact(req.Artifact, s.cfg.Now()); err != nil {
		return Object{}, err
	}
	if req.Kind != KindFolder && req.Kind != KindFile && req.Kind != KindDoc {
		return Object{}, ErrInvalid
	}
	product, err := normalizeObjectProduct(req.Product, req.Kind)
	if err != nil {
		return Object{}, err
	}
	req.Product = product
	if req.Kind == KindFolder && len(req.Content) != 0 {
		return Object{}, ErrInvalid
	}
	limit := MaxUploadBytes
	if multipartID, _ := ctx.Value(multipartCompletionContextKey{}).(string); multipartID != "" {
		limit = MaxMultipartBytes
	}
	if len(req.Content) > limit {
		return Object{}, ErrInvalid
	}
	req.Content = bytes.Clone(req.Content)
	if req.Encryption.ClientSide {
		if req.Encryption.Algorithm != "AES-256-GCM" || req.Encryption.RecoveryPolicy == "" {
			return Object{}, ErrInvalid
		}
	} else if req.Encryption.Algorithm != "" || req.Encryption.KeyHint != "" {
		return Object{}, ErrInvalid
	}
	if req.Kind != KindFolder {
		if req.MIME == "" {
			req.MIME = "application/octet-stream"
		}
		if err := scanOriginalContent(ctx, s.cfg.Scanner, req.Name, req.MIME, req.Content); err != nil {
			return Object{}, err
		}
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return Object{}, err
	}
	defer s.unlockObjectState()
	if req.ParentID != "" {
		parent, err := s.require(actor, req.ParentID, 2)
		if err != nil || parent.Kind != KindFolder || !s.objectVisibleInTreeLocked(parent) || parent.Product != req.Product {
			return Object{}, ErrDenied
		}
	}
	if s.objectWriteErr != nil {
		return Object{}, s.objectWriteErr
	}
	if err := ctx.Err(); err != nil {
		return Object{}, err
	}
	before, err := snapshotObjectState(s.state)
	if err != nil {
		return Object{}, err
	}
	operation, operationKey, err := s.prepareObjectCreateLocked(ctx, actor, req)
	if err != nil {
		return Object{}, err
	}
	multipartID, _ := ctx.Value(multipartCompletionContextKey{}).(string)
	var multipartRequestID, multipartOrderHash string
	if multipartID != "" {
		u, exists := s.state.MultipartUploads[multipartID]
		if operationKey != "" || !exists || u.ID != multipartID || u.Owner != actor || u.Product != req.Product || u.Status != "completing" {
			return Object{}, ErrInvalid
		}
		if prior, exists := s.state.ObjectOperations[multipartCompletionKey(actor, multipartID)]; exists {
			requestID, _ := ctx.Value(multipartCompletionRequestKey{}).(string)
			if requestID == "" || prior.Fingerprint != "multipart.complete.entered/v1" || prior.ObjectID != multipartID || prior.Selection == nil || prior.Selection.Action != "multipart-completion-enter" || prior.Selection.ObjectID != multipartID || prior.Selection.ExpectedRevision != requestID {
				return Object{}, ErrInvalid
			}
			multipartRequestID, multipartOrderHash = requestID, prior.Selection.TargetSHA256
			if !objectRequestID.MatchString(multipartRequestID) || len(multipartOrderHash) != 64 {
				return Object{}, ErrInvalid
			}
		} else if requestID, _ := ctx.Value(multipartCompletionRequestKey{}).(string); requestID != "" {
			return Object{}, ErrInvalid
		}
	}
	if operationKey != "" && operation.ObjectID != "" {
		obj, exists := s.state.Objects[operation.ObjectID]
		if !exists {
			return Object{}, errObjectOperationRetired
		}
		if obj.Owner != actor || obj.Product != req.Product {
			return Object{}, ErrDenied
		}
		return detachedObject(obj), nil
	}
	now := s.cfg.Now()
	storageClass, storageClassVersion, storageReadMode := initialStorageState(req.Kind)
	obj := Object{ID: newID("obj"), Revision: 1, Product: req.Product, Owner: actor, ParentID: req.ParentID, Kind: req.Kind, Name: strings.TrimSpace(req.Name), MIME: req.MIME, CreatedAt: now, UpdatedAt: now, Encryption: req.Encryption, Artifact: req.Artifact, StorageClass: storageClass, StorageClassVersion: storageClassVersion, StorageReadMode: storageReadMode}
	if req.Kind != KindFolder {
		h := hashBytes(req.Content)
		if s.blobDeletes[h] || s.storageHashUnresolvedLocked(h) {
			return Object{}, ErrInvalid
		}
		if s.usedLocked(actor)+s.additionalLocked(actor, obj.Product, h, int64(len(req.Content))) > s.cfg.QuotaBytes {
			return Object{}, errors.New("storage quota exceeded")
		}
		path, err := s.putObjectBlob(ctx, actor, req.Product, h, req.Content)
		if err != nil {
			return Object{}, err
		}
		if err := ctx.Err(); err != nil {
			return Object{}, err
		}
		obj.Hash = h
		binding := bindObjectBytes(req.Content)
		obj.Binding = &binding
		obj.Size = int64(len(req.Content))
		obj.Version = 1
		obj.ScanStatus = "accepted"
		s.settleStorageLocked(actor, obj.Product)
		s.state.Versions[obj.ID] = []Version{{ObjectID: obj.ID, Number: 1, Hash: h, Binding: obj.Binding, Size: obj.Size, MIME: obj.MIME, BlobPath: path, Author: actor, CreatedAt: now, StorageClass: StorageClassHot, StorageClassVersion: 1, StorageReadMode: StorageReadImmediate}}
	}
	s.state.Objects[obj.ID] = detachedObject(obj)
	if multipartID != "" {
		if s.state.ObjectOperations == nil {
			s.state.ObjectOperations = map[string]objectCreateOperation{}
		}
		selection := ObjectMutationSelection{Action: "multipart-complete", ObjectID: multipartID, ExpectedRevision: strconv.FormatInt(obj.Size, 10), TargetSHA256: obj.Hash}
		// Existing selection fields carry the original request and ordered-part
		// digest only for this action; they are DATA, never a role or authority.
		selection.Role, selection.TokenSHA256 = multipartRequestID, multipartOrderHash
		s.state.ObjectOperations[multipartCompletionKey(actor, multipartID)] = objectCreateOperation{Fingerprint: "multipart.complete/v1", ObjectID: obj.ID, Kind: obj.Kind, ParentID: obj.ParentID, Selection: &selection}
		delete(s.state.MultipartUploads, multipartID)
	}
	if operationKey != "" {
		operation.ObjectID = obj.ID
		if s.state.ObjectOperations == nil {
			s.state.ObjectOperations = map[string]objectCreateOperation{}
		}
		s.state.ObjectOperations[operationKey] = operation
	}
	if obj.Kind != KindFolder {
		s.meterLocked(actor, obj.Product, obj.Size, 0, obj.Size, 0, 0)
	}
	details := map[string]any{"product": obj.Product, "kind": obj.Kind, "hash": obj.Hash, "clientEncrypted": obj.Encryption.ClientSide, "artifact": detachedArtifact(obj.Artifact)}
	if multipartID != "" {
		details["multipartUploadId"] = multipartID
	}
	if err := s.persistObjectState(before, "object.create", actor, obj.ID, details); err != nil {
		return Object{}, err
	}
	return detachedObject(obj), nil
}

func copyMultipartView(u MultipartUpload) MultipartUpload {
	if u.Parts != nil {
		parts := make(map[int]MultipartPart, len(u.Parts))
		for n, part := range u.Parts {
			parts[n] = part
		}
		u.Parts = parts
	}
	if u.Artifact != nil {
		artifact := *u.Artifact
		if artifact.RetentionEnds != nil {
			until := *artifact.RetentionEnds
			artifact.RetentionEnds = &until
		}
		u.Artifact = &artifact
	}
	return u
}

func (s *Service) InitiateMultipart(actor string, req CreateObjectRequest, expectedSize int64, expectedHash string) (MultipartUpload, error) {
	return s.initiateMultipartOriginal(actor, "", req, expectedSize, expectedHash)
}

func (s *Service) initiateMultipartOriginal(actor, requestID string, req CreateObjectRequest, expectedSize int64, expectedHash string) (MultipartUpload, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return MultipartUpload{}, stateCallErr
	}
	defer releaseStateCall()
	if err := s.objectWriteFence(); err != nil {
		return MultipartUpload{}, err
	}
	if !validAccount(actor) || validateName(req.Name) != nil || req.Kind != KindFile || expectedSize < 1 || expectedSize > MaxMultipartBytes || len(expectedHash) != 64 {
		return MultipartUpload{}, ErrInvalid
	}
	if err := validateArtifact(req.Artifact, s.cfg.Now()); err != nil {
		return MultipartUpload{}, err
	}
	if _, err := hex.DecodeString(expectedHash); err != nil || expectedHash != strings.ToLower(expectedHash) {
		return MultipartUpload{}, ErrInvalid
	}
	product, err := normalizeObjectProduct(req.Product, KindFile)
	if err != nil {
		return MultipartUpload{}, err
	}
	req.Product = product
	if req.Encryption.ClientSide {
		if req.Encryption.Algorithm != "AES-256-GCM" || req.Encryption.RecoveryPolicy == "" {
			return MultipartUpload{}, ErrInvalid
		}
	} else if req.Encryption.Algorithm != "" || req.Encryption.KeyHint != "" {
		return MultipartUpload{}, ErrInvalid
	}
	if req.MIME == "" {
		req.MIME = "application/octet-stream"
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return MultipartUpload{}, err
	}
	defer s.unlockObjectState()
	if req.ParentID != "" {
		p, err := s.require(actor, req.ParentID, 2)
		if err != nil || p.Kind != KindFolder || !s.objectVisibleInTreeLocked(p) || p.Product != req.Product {
			return MultipartUpload{}, ErrDenied
		}
	}
	var operationKey, operationFingerprint string
	if requestID != "" {
		if req.Product != "cloud" || !objectRequestID.MatchString(requestID) || len(req.Content) != 0 {
			return MultipartUpload{}, ErrInvalid
		}
		req.Name = strings.TrimSpace(req.Name)
		req.Content = nil
		fingerprint, err := multipartOriginalFingerprint(req, expectedSize, expectedHash)
		if err != nil {
			return MultipartUpload{}, err
		}
		operationKey = objectOperationKey(actor, req.Product, requestID)
		operationFingerprint = fingerprint
		if previous, ok := s.state.ObjectOperations[operationKey]; ok {
			if previous.Fingerprint != operationFingerprint || previous.ParentID != req.ParentID {
				return MultipartUpload{}, errObjectOperationConflict
			}
			return MultipartUpload{}, errObjectOperationRetired
		}
	}
	now := s.cfg.Now()
	u := copyMultipartView(MultipartUpload{ID: newID("upload"), Product: req.Product, Owner: actor, ParentID: req.ParentID, Name: strings.TrimSpace(req.Name), MIME: req.MIME, Encryption: req.Encryption, Artifact: req.Artifact, ExpectedSize: expectedSize, ExpectedHash: expectedHash, Status: "active", Parts: map[int]MultipartPart{}, CreatedAt: now, UpdatedAt: now})
	if _, exists := s.state.MultipartUploads[u.ID]; exists {
		return MultipartUpload{}, ErrInvalid
	}
	if _, exists := s.state.ObjectOperations[multipartCompletionKey(actor, u.ID)]; exists {
		return MultipartUpload{}, ErrInvalid
	}
	before, err := snapshotObjectState(s.state)
	if err != nil {
		return MultipartUpload{}, err
	}
	s.state.MultipartUploads[u.ID] = u
	if operationKey != "" {
		if s.state.ObjectOperations == nil {
			s.state.ObjectOperations = map[string]objectCreateOperation{}
		}
		s.state.ObjectOperations[operationKey] = objectCreateOperation{Fingerprint: operationFingerprint, ObjectID: u.ID, ParentID: u.ParentID}
	}
	if err := s.persistObjectState(before, "multipart.initiate", actor, "", map[string]any{"product": u.Product, "uploadId": u.ID, "expectedSize": expectedSize, "expectedHash": expectedHash}); err != nil {
		return MultipartUpload{}, err
	}
	return copyMultipartView(u), nil
}

func (s *Service) PutMultipartPart(ctx context.Context, actor, id string, number int, body []byte, claimedHash string) (MultipartPart, error) {
	return s.putMultipartPartOriginal(ctx, actor, id, "", number, body, claimedHash)
}

func (s *Service) putMultipartPartOriginal(ctx context.Context, actor, id, requestID string, number int, body []byte, claimedHash string) (MultipartPart, error) {
	if ctx == nil {
		return MultipartPart{}, ErrInvalid
	}
	if err := ctx.Err(); err != nil {
		return MultipartPart{}, err
	}
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return MultipartPart{}, stateCallErr
	}
	defer releaseStateCall()
	if err := s.objectWriteFence(); err != nil {
		return MultipartPart{}, err
	}
	if err := ctx.Err(); err != nil {
		return MultipartPart{}, err
	}
	if number < 1 || number > MaxMultipartParts || len(body) < 1 || len(body) > MaxUploadBytes || hashBytes(body) != claimedHash {
		return MultipartPart{}, ErrInvalid
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return MultipartPart{}, err
	}
	u, ok := s.state.MultipartUploads[id]
	if !ok {
		s.unlockObjectState()
		return MultipartPart{}, ErrNotFound
	}
	if u.Owner != actor {
		s.unlockObjectState()
		return MultipartPart{}, ErrDenied
	}
	if u.Status != "active" {
		s.unlockObjectState()
		return MultipartPart{}, ErrInvalid
	}
	if err := ctx.Err(); err != nil {
		s.unlockObjectState()
		return MultipartPart{}, err
	}
	var key, entered, committed string
	if requestID != "" {
		if u.Product != "cloud" || !objectRequestID.MatchString(requestID) {
			s.unlockObjectState()
			return MultipartPart{}, ErrInvalid
		}
		key = objectOperationKey(actor, u.Product, requestID)
		if _, exists := s.state.ObjectOperations[key]; exists {
			s.unlockObjectState()
			return MultipartPart{}, errObjectOperationRetired
		}
	}
	if err := s.beginBlobWriteLocked(claimedHash); err != nil {
		s.unlockObjectState()
		return MultipartPart{}, err
	}
	defer s.endBlobWrite(claimedHash)
	if requestID != "" {
		selection := ObjectMutationSelection{Action: "multipart-part", ObjectID: id, ExpectedRevision: strconv.Itoa(number), HistoricalVersion: len(body), TargetSHA256: claimedHash}
		raw, err := json.Marshal(selection)
		if err != nil {
			s.unlockObjectState()
			return MultipartPart{}, err
		}
		entered = "multipart.part.entered/v1:" + hashBytes(raw)
		committed = "multipart.part.committed/v1:" + hashBytes(raw)
		before, err := snapshotObjectState(s.state)
		if err != nil {
			s.unlockObjectState()
			return MultipartPart{}, err
		}
		if s.state.ObjectOperations == nil {
			s.state.ObjectOperations = map[string]objectCreateOperation{}
		}
		s.state.ObjectOperations[key] = objectCreateOperation{Fingerprint: entered, ObjectID: id, ParentID: u.ParentID, Selection: &selection}
		if err = s.persistObjectState(before, "multipart.part.enter", actor, "", map[string]any{"product": u.Product, "uploadId": id, "part": number}); err != nil {
			s.unlockObjectState()
			return MultipartPart{}, err
		}
	}
	s.unlockObjectState()
	ref, err := s.putObjectBlob(ctx, actor, u.Product, claimedHash, body)
	if err != nil {
		return MultipartPart{}, err
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return MultipartPart{}, err
	}
	defer s.unlockObjectState()
	current, ok := s.state.MultipartUploads[id]
	if !ok || current.ID != u.ID || current.Owner != u.Owner || current.Product != u.Product || current.Status != "active" {
		return MultipartPart{}, ErrInvalid
	}
	before, err := snapshotObjectState(s.state)
	if err != nil {
		return MultipartPart{}, err
	}
	if key != "" {
		op, exists := s.state.ObjectOperations[key]
		if !exists || op.Fingerprint != entered || op.ObjectID != id {
			return MultipartPart{}, errObjectOperationConflict
		}
		op.Fingerprint = committed
		s.state.ObjectOperations[key] = op
	}
	u = copyMultipartView(current)
	p := MultipartPart{Number: number, Size: int64(len(body)), Hash: claimedHash, Ref: ref, OriginalRequestID: requestID}
	u.Parts[number] = p
	u.UpdatedAt = s.cfg.Now()
	s.state.MultipartUploads[id] = u
	if err := s.persistObjectState(before, "multipart.part", actor, "", map[string]any{"product": u.Product, "uploadId": id, "part": number, "size": len(body), "hash": claimedHash}); err != nil {
		return MultipartPart{}, err
	}
	return p, nil
}

func (s *Service) GetMultipart(actor, id string) (MultipartUpload, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return MultipartUpload{}, stateCallErr
	}
	defer releaseStateCall()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.objectWriteErr != nil {
		return MultipartUpload{}, s.objectWriteErr
	}
	u, ok := s.state.MultipartUploads[id]
	if !ok {
		return MultipartUpload{}, ErrNotFound
	}
	if u.Owner != actor {
		return MultipartUpload{}, ErrDenied
	}
	return copyMultipartView(u), nil
}

func (s *Service) CancelMultipart(actor, id string) error {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return stateCallErr
	}
	defer releaseStateCall()
	if err := s.objectWriteFence(); err != nil {
		return err
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return err
	}
	defer s.unlockObjectState()
	u, ok := s.state.MultipartUploads[id]
	if !ok {
		return ErrNotFound
	}
	if u.Owner != actor {
		return ErrDenied
	}
	if u.Status != "active" {
		return ErrInvalid
	}
	if s.multipartPartUnresolvedForUploadLocked(id) {
		return errObjectCommitUnknown
	}
	before, err := snapshotObjectState(s.state)
	if err != nil {
		return err
	}
	delete(s.state.MultipartUploads, id)
	return s.persistObjectState(before, "multipart.cancel", actor, "", map[string]any{"product": u.Product, "uploadId": id, "parts": len(u.Parts)})
}

func (s *Service) CompleteMultipart(ctx context.Context, actor, id string, ordered []int) (Object, error) {
	return s.completeMultipartOriginal(ctx, actor, id, "", ordered)
}

func (s *Service) completeMultipartOriginal(ctx context.Context, actor, id, requestID string, ordered []int) (Object, error) {
	return s.completeMultipartWithBindings(ctx, actor, id, requestID, ordered, nil)
}

func (s *Service) completeMultipartWithBindings(ctx context.Context, actor, id, requestID string, ordered []int, bindings []multipartBoundPart) (Object, error) {
	if ctx == nil {
		return Object{}, ErrInvalid
	}
	if err := ctx.Err(); err != nil {
		return Object{}, err
	}
	ordered = append([]int(nil), ordered...)
	if bindings != nil {
		bindings = append([]multipartBoundPart{}, bindings...)
	}
	if bindings != nil && !objectRequestID.MatchString(requestID) {
		return Object{}, ErrInvalid
	}
	if requestID != "" && !objectRequestID.MatchString(requestID) {
		return Object{}, ErrInvalid
	}
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return Object{}, stateCallErr
	}
	defer releaseStateCall()
	if err := s.objectWriteFence(); err != nil {
		return Object{}, err
	}
	if err := ctx.Err(); err != nil {
		return Object{}, err
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return Object{}, err
	}
	u, ok := s.state.MultipartUploads[id]
	if !ok {
		s.unlockObjectState()
		return Object{}, ErrNotFound
	}
	if u.Owner != actor {
		s.unlockObjectState()
		return Object{}, ErrDenied
	}
	if requestID != "" && u.Product != "cloud" {
		s.unlockObjectState()
		return Object{}, ErrInvalid
	}
	if prior, exists := s.state.ObjectOperations[multipartCompletionKey(actor, id)]; exists && prior.Fingerprint == "multipart.complete.entered/v1" {
		s.unlockObjectState()
		return Object{}, errObjectCommitUnknown
	}
	if s.multipartPartUnresolvedForUploadLocked(id) {
		s.unlockObjectState()
		return Object{}, errObjectCommitUnknown
	}
	if u.Status != "active" || u.ExpectedSize < 1 || u.ExpectedSize > MaxMultipartBytes || len(ordered) == 0 || len(ordered) > MaxMultipartParts || len(ordered) != len(u.Parts) {
		s.unlockObjectState()
		return Object{}, ErrInvalid
	}
	boundDigest := ""
	if bindings != nil {
		if u.ParentID != "" {
			parent, e := s.require(actor, u.ParentID, 2)
			if e != nil || parent.Kind != KindFolder || parent.Product != u.Product || !s.objectVisibleInTreeLocked(parent) {
				s.unlockObjectState()
				return Object{}, ErrDenied
			}
		}
		var err error
		ordered, boundDigest, err = s.validateMultipartBoundPartsLocked(actor, id, u, bindings)
		if err != nil {
			s.unlockObjectState()
			return Object{}, err
		}
	}
	// These facts are already fixed under the upload lock. Reject impossible
	// selections before recording the original or entering any provider read.
	lastPart := 0
	var declaredSize int64
	for _, number := range ordered {
		part, exists := u.Parts[number]
		if number <= lastPart || !exists || part.Number != number || part.Size < 1 || part.Size > MaxUploadBytes || part.Size > u.ExpectedSize-declaredSize {
			s.unlockObjectState()
			return Object{}, ErrInvalid
		}
		declaredSize += part.Size
		lastPart = number
	}
	if declaredSize != u.ExpectedSize {
		s.unlockObjectState()
		return Object{}, ErrInvalid
	}
	if err := ctx.Err(); err != nil {
		s.unlockObjectState()
		return Object{}, err
	}
	before, err := json.Marshal(s.state)
	if err != nil {
		s.unlockObjectState()
		return Object{}, err
	}
	u.Status = "completing"
	s.state.MultipartUploads[id] = u
	if requestID != "" {
		if s.state.ObjectOperations == nil {
			s.state.ObjectOperations = map[string]objectCreateOperation{}
		}
		raw, _ := json.Marshal(ordered)
		selectionDigest := hashBytes(raw)
		if bindings != nil {
			selectionDigest = boundDigest
		}
		selection := ObjectMutationSelection{Action: "multipart-completion-enter", ObjectID: id, ExpectedRevision: requestID, TargetSHA256: selectionDigest}
		s.state.ObjectOperations[multipartCompletionKey(actor, id)] = objectCreateOperation{Fingerprint: "multipart.complete.entered/v1", ObjectID: id, ParentID: u.ParentID, Selection: &selection}
	}
	if err := s.persistUnauditedSnapshotLocked(before, "multipart.complete.prepare", actor, id); err != nil {
		s.unlockObjectState()
		return Object{}, err
	}
	s.unlockObjectState()
	failed := func() error {
		if requestID != "" {
			return nil
		}
		s.mu.Lock()
		if err := s.objectWriteErr; err != nil {
			s.mu.Unlock()
			return err
		}
		defer s.unlockObjectState()
		v, ok := s.state.MultipartUploads[id]
		if !ok {
			return ErrNotFound
		}
		if v.ID != u.ID || v.Owner != actor || v.Product != u.Product || v.Status != "completing" {
			return ErrInvalid
		}
		before, err := snapshotObjectState(s.state)
		if err != nil {
			return err
		}
		v.Status = "active"
		s.state.MultipartUploads[id] = v
		return s.persistObjectState(before, "multipart.reset", actor, "", map[string]any{"product": v.Product, "uploadId": id})
	}
	var all bytes.Buffer
	last := 0
	for _, n := range ordered {
		if n <= last {
			return Object{}, errors.Join(ErrInvalid, failed())
		}
		p, ok := u.Parts[n]
		if !ok {
			return Object{}, errors.Join(ErrInvalid, failed())
		}
		b, err := s.cfg.ObjectStore.Get(ctx, p.Ref, p.Hash)
		if err != nil {
			return Object{}, errors.Join(err, failed())
		}
		if int64(len(b)) != p.Size || hashBytes(b) != p.Hash {
			return Object{}, errors.Join(errors.New("multipart part integrity mismatch"), failed())
		}
		all.Write(b)
		last = n
	}
	body := all.Bytes()
	if int64(len(body)) != u.ExpectedSize || hashBytes(body) != u.ExpectedHash {
		return Object{}, errors.Join(errors.New("multipart final integrity mismatch"), failed())
	}
	createCtx := context.WithValue(ctx, multipartCompletionContextKey{}, id)
	if requestID != "" {
		createCtx = context.WithValue(createCtx, multipartCompletionRequestKey{}, requestID)
	}
	obj, err := s.Create(createCtx, actor, CreateObjectRequest{Product: u.Product, ParentID: u.ParentID, Kind: KindFile, Name: u.Name, MIME: u.MIME, Content: body, Encryption: u.Encryption, Artifact: u.Artifact})
	if err != nil {
		return Object{}, errors.Join(err, failed())
	}
	return obj, nil
}

func (s *Service) InitiateDirectUpload(ctx context.Context, actor string, req CreateObjectRequest, expectedSize int64, expectedHash string) (DirectUpload, DirectUploadPlan, error) {
	req.Artifact = detachedArtifact(req.Artifact)
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return DirectUpload{}, DirectUploadPlan{}, stateCallErr
	}
	defer releaseStateCall()
	if ctx == nil {
		return DirectUpload{}, DirectUploadPlan{}, ErrInvalid
	}
	if err := s.objectWriteFence(); err != nil {
		return DirectUpload{}, DirectUploadPlan{}, err
	}
	provider, ok := s.cfg.ObjectStore.(DirectUploadStore)
	if !ok {
		return DirectUpload{}, DirectUploadPlan{}, errors.New("presigned direct upload unavailable for configured object store")
	}
	if !validAccount(actor) || validateName(req.Name) != nil || req.Kind != KindFile || expectedSize < 1 || expectedSize > MaxDirectUploadBytes || len(expectedHash) != 64 {
		return DirectUpload{}, DirectUploadPlan{}, ErrInvalid
	}
	if err := validateArtifact(req.Artifact, s.cfg.Now()); err != nil {
		return DirectUpload{}, DirectUploadPlan{}, err
	}
	if _, err := hex.DecodeString(expectedHash); err != nil || expectedHash != strings.ToLower(expectedHash) {
		return DirectUpload{}, DirectUploadPlan{}, ErrInvalid
	}
	product, productErr := normalizeObjectProduct(req.Product, KindFile)
	if productErr != nil {
		return DirectUpload{}, DirectUploadPlan{}, productErr
	}
	req.Product = product
	if req.MIME == "" {
		req.MIME = "application/octet-stream"
	}
	if req.Encryption.ClientSide {
		if req.Encryption.Algorithm != "AES-256-GCM" || req.Encryption.RecoveryPolicy == "" {
			return DirectUpload{}, DirectUploadPlan{}, ErrInvalid
		}
	} else if req.Encryption.Algorithm != "" || req.Encryption.KeyHint != "" {
		return DirectUpload{}, DirectUploadPlan{}, ErrInvalid
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return DirectUpload{}, DirectUploadPlan{}, err
	}
	if req.ParentID != "" {
		p, err := s.require(actor, req.ParentID, 2)
		if err != nil || p.Kind != KindFolder || !s.objectVisibleInTreeLocked(p) || p.Product != req.Product {
			s.unlockObjectState()
			return DirectUpload{}, DirectUploadPlan{}, ErrDenied
		}
	}
	if err := s.beginBlobWriteLocked(expectedHash); err != nil {
		s.unlockObjectState()
		return DirectUpload{}, DirectUploadPlan{}, err
	}
	defer s.endBlobWrite(expectedHash)
	requestID, _ := ctx.Value(directInitiationContextKey{}).(string)
	originalID, err := s.reserveDirectInitiationLocked(actor, requestID, req, expectedSize, expectedHash)
	if err != nil {
		s.unlockObjectState()
		return DirectUpload{}, DirectUploadPlan{}, err
	}
	s.unlockObjectState()
	plan, err := provider.Presign(ctx, DirectUploadRequest{Scope: objectStorageScope(actor, req.Product), Hash: expectedHash, Size: expectedSize, MIME: req.MIME})
	if err != nil {
		return DirectUpload{}, DirectUploadPlan{}, err
	}
	now := s.cfg.Now()
	if originalID == "" {
		originalID = newID("direct")
	}
	u := DirectUpload{ID: originalID, Product: req.Product, Owner: actor, ParentID: req.ParentID, Name: strings.TrimSpace(req.Name), MIME: req.MIME, Encryption: req.Encryption, Artifact: req.Artifact, ExpectedSize: expectedSize, ExpectedHash: expectedHash, ProviderRef: plan.Ref, Status: "awaiting-upload", CreatedAt: now, UpdatedAt: now, ExpiresAt: plan.ExpiresAt}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return DirectUpload{}, DirectUploadPlan{}, err
	}
	defer s.unlockObjectState()
	s.state.DirectUploads[u.ID] = detachedDirectUpload(u)
	if err := s.persist("direct.initiate", actor, "", map[string]any{"product": u.Product, "directUploadId": u.ID, "size": expectedSize, "hash": expectedHash, "expiresAt": plan.ExpiresAt}); err != nil {
		delete(s.state.DirectUploads, u.ID)
		return DirectUpload{}, DirectUploadPlan{}, err
	}
	public := detachedDirectUpload(u)
	public.ProviderRef = ""
	publicPlan := plan
	publicPlan.Ref = ""
	return public, publicPlan, nil
}

func (s *Service) GetDirectUpload(actor, id string) (DirectUpload, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return DirectUpload{}, stateCallErr
	}
	defer releaseStateCall()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.objectWriteErr != nil {
		return DirectUpload{}, s.objectWriteErr
	}
	u, ok := s.state.DirectUploads[id]
	if !ok {
		return DirectUpload{}, ErrNotFound
	}
	if u.Owner != actor {
		return DirectUpload{}, ErrDenied
	}
	if u.ObjectID != "" && u.Status != "completed" {
		return DirectUpload{}, ErrInvalid
	}
	u.CommitOutcome = "UNKNOWN"
	if u.Status == "completed" && u.ObjectID != "" {
		u.CommitOutcome = "COMMITTED"
	}
	u.ProviderRef = ""
	return detachedDirectUpload(u), nil
}

func (s *Service) CompleteDirectUpload(ctx context.Context, actor, id string) (Object, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return Object{}, stateCallErr
	}
	defer releaseStateCall()
	if err := s.objectWriteFence(); err != nil {
		return Object{}, err
	}
	provider, ok := s.cfg.ObjectStore.(DirectUploadStore)
	if !ok {
		return Object{}, errors.New("presigned direct upload unavailable for configured object store")
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return Object{}, err
	}
	u, ok := s.state.DirectUploads[id]
	if !ok {
		s.unlockObjectState()
		return Object{}, ErrNotFound
	}
	if u.Owner != actor {
		s.unlockObjectState()
		return Object{}, ErrDenied
	}
	if u.Status != "awaiting-upload" || !u.ExpiresAt.After(s.cfg.Now()) {
		s.unlockObjectState()
		return Object{}, ErrInvalid
	}
	u.Status = "verifying"
	u.UpdatedAt = s.cfg.Now()
	s.state.DirectUploads[id] = u
	s.unlockObjectState()
	verified, err := provider.VerifyDirect(ctx, u.ProviderRef, u.ExpectedHash, u.ExpectedSize)
	if err != nil {
		verifyErr := err
		s.mu.Lock()
		if err := s.objectWriteErr; err != nil {
			s.mu.Unlock()
			return Object{}, errors.Join(verifyErr, err)
		}
		current, ok := s.state.DirectUploads[id]
		if !ok || current.Owner != actor || current.Status != "verifying" {
			s.mu.Unlock()
			return Object{}, errors.Join(verifyErr, ErrInvalid)
		}
		resetErr := s.resetDirectVerificationLocked(u)
		s.unlockObjectState()
		return Object{}, errors.Join(verifyErr, resetErr)
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return Object{}, err
	}
	defer s.unlockObjectState()
	current, ok := s.state.DirectUploads[id]
	if !ok || current.Owner != actor || current.Status != "verifying" {
		return Object{}, ErrInvalid
	}
	if u.ParentID != "" {
		p, err := s.require(actor, u.ParentID, 2)
		if err != nil || p.Kind != KindFolder || p.TrashedAt != nil {
			return Object{}, errors.Join(ErrDenied, s.resetDirectVerificationLocked(u))
		}
	}
	if s.usedLocked(actor)+s.additionalLocked(actor, u.Product, u.ExpectedHash, u.ExpectedSize) > s.cfg.QuotaBytes {
		return Object{}, errors.Join(errors.New("storage quota exceeded"), s.resetDirectVerificationLocked(u))
	}
	before, err := json.Marshal(s.state)
	if err != nil {
		return Object{}, errors.Join(err, s.resetDirectVerificationLocked(u))
	}
	now := s.cfg.Now()
	obj := Object{ID: newID("obj"), Product: u.Product, Owner: actor, ParentID: u.ParentID, Kind: KindFile, Name: u.Name, MIME: u.MIME, Size: u.ExpectedSize, Hash: u.ExpectedHash, Version: 1, CreatedAt: now, UpdatedAt: now, Encryption: u.Encryption, Artifact: u.Artifact, ScanStatus: verified.ScanStatus, StorageClass: StorageClassHot, StorageClassVersion: 1, StorageReadMode: StorageReadImmediate}
	s.settleStorageLocked(actor, obj.Product)
	s.state.Objects[obj.ID] = detachedObject(obj)
	s.state.Versions[obj.ID] = []Version{{ObjectID: obj.ID, Number: 1, Hash: obj.Hash, Size: obj.Size, MIME: obj.MIME, BlobPath: u.ProviderRef, Author: actor, CreatedAt: now, StorageClass: StorageClassHot, StorageClassVersion: 1, StorageReadMode: StorageReadImmediate}}
	s.meterLocked(actor, obj.Product, obj.Size, 0, obj.Size, 0, 0)
	u.Status = "completed"
	u.ObjectID = obj.ID
	u.UpdatedAt = now
	s.state.DirectUploads[id] = u
	if err := s.persist("direct.complete", actor, obj.ID, map[string]any{"directUploadId": id, "hash": obj.Hash, "size": obj.Size, "scanStatus": obj.ScanStatus}); err != nil {
		var restored persistentState
		if json.Unmarshal(before, &restored) == nil {
			s.state = restored
		}
		return Object{}, err
	}
	return detachedObject(obj), nil
}

func (s *Service) resetDirectVerificationLocked(u DirectUpload) error {
	before, err := json.Marshal(s.state)
	if err != nil {
		return err
	}
	u.Status = "awaiting-upload"
	u.UpdatedAt = s.cfg.Now()
	s.state.DirectUploads[u.ID] = u
	return s.persistUnauditedSnapshotLocked(before, "direct.verify.reset", u.Owner, u.ID)
}

func (s *Service) CancelDirectUpload(ctx context.Context, actor, id string) (DirectUpload, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return DirectUpload{}, stateCallErr
	}
	defer releaseStateCall()
	if err := s.objectWriteFence(); err != nil {
		return DirectUpload{}, err
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return DirectUpload{}, err
	}
	u, ok := s.state.DirectUploads[id]
	if !ok {
		s.unlockObjectState()
		return DirectUpload{}, ErrNotFound
	}
	if u.Owner != actor {
		s.unlockObjectState()
		return DirectUpload{}, ErrDenied
	}
	if u.Status != "awaiting-upload" && u.Status != "verifying" {
		s.unlockObjectState()
		return DirectUpload{}, ErrInvalid
	}
	if s.blobWrites[u.ExpectedHash] != 0 || s.blobDeletes[u.ExpectedHash] || s.storageHashUnresolvedLocked(u.ExpectedHash) {
		s.unlockObjectState()
		return DirectUpload{}, ErrInvalid
	}
	if s.blobReferencedLocked(u.ProviderRef, u.ExpectedHash, id) {
		before, err := json.Marshal(s.state)
		if err != nil {
			s.unlockObjectState()
			return DirectUpload{}, err
		}
		u.Status = "canceled"
		u.UpdatedAt = s.cfg.Now()
		s.state.DirectUploads[id] = u
		if err := s.persistUnauditedSnapshotLocked(before, "direct.cancel.shared-retained", actor, id); err != nil {
			s.unlockObjectState()
			return DirectUpload{}, err
		}
		s.unlockObjectState()
		u.ProviderRef = ""
		return detachedDirectUpload(u), nil
	}
	// Persist the claim before entering the provider. A cold restart cannot
	// distinguish an interrupted deletion from one that reached the provider.
	before, err := json.Marshal(s.state)
	if err != nil {
		s.unlockObjectState()
		return DirectUpload{}, err
	}
	u.Status = "cancel-pending-provider-delete"
	u.UpdatedAt = s.cfg.Now()
	s.state.DirectUploads[id] = u
	if err := s.persistUnauditedSnapshotLocked(before, "direct.cancel.prepare", actor, id); err != nil {
		s.unlockObjectState()
		return DirectUpload{}, err
	}
	if s.blobDeletes == nil {
		s.blobDeletes = map[string]bool{}
	}
	s.blobDeletes[u.ExpectedHash] = true
	s.unlockObjectState()
	defer func() { s.mu.Lock(); delete(s.blobDeletes, u.ExpectedHash); s.mu.Unlock() }()
	err = s.cfg.ObjectStore.Delete(ctx, u.ProviderRef, u.ExpectedHash)
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return DirectUpload{}, err
	}
	defer s.unlockObjectState()
	current, ok := s.state.DirectUploads[id]
	if !ok || !reflect.DeepEqual(current, u) {
		return DirectUpload{}, errors.Join(err, ErrInvalid)
	}
	u.UpdatedAt = s.cfg.Now()
	if err != nil {
		u.Status = "cancel-pending-provider-delete"
	} else {
		u.Status = "canceled"
	}
	s.state.DirectUploads[id] = u
	if persistErr := s.persist("direct.cancel", actor, "", map[string]any{"product": u.Product, "directUploadId": id, "status": u.Status}); persistErr != nil {
		return DirectUpload{}, persistErr
	}
	if err != nil {
		u.ProviderRef = ""
		return detachedDirectUpload(u), errors.New("direct upload canceled; provider object deletion pending")
	}
	u.ProviderRef = ""
	return detachedDirectUpload(u), nil
}

func (s *Service) SaveDocument(ctx context.Context, actor, id string, req SaveDocumentRequest) (Object, error) {
	return s.saveDocumentInProduct(ctx, actor, "", id, req)
}

func (s *Service) saveDocumentInProduct(ctx context.Context, actor, product, id string, req SaveDocumentRequest) (Object, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return Object{}, stateCallErr
	}
	defer releaseStateCall()
	return s.saveObjectContent(ctx, actor, product, id, nil, req.BaseVersion, bytes.NewReader(req.Content), nil, KindDoc)
}

func (s *Service) List(actor string, opt ListOptions) ([]Object, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return nil, stateCallErr
	}
	defer releaseStateCall()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.pendingACLCollectionReadLocked(actor, opt.Product); err != nil {
		return nil, err
	}
	if err := s.pendingLifecycleCollectionReadLocked(actor, opt.Product); err != nil {
		return nil, err
	}
	if err := s.pendingStarCollectionReadLocked(actor, opt); err != nil {
		return nil, err
	}
	if err := s.pendingPermanentDeleteListLocked(opt); err != nil {
		return nil, err
	}
	if err := s.pendingErasePrepareProductLocked(opt.Product); err != nil {
		return nil, err
	}
	q := strings.ToLower(strings.TrimSpace(opt.Query))
	out := []Object{}
	for _, obj := range s.state.Objects {
		if opt.Product != "" && obj.Product != opt.Product {
			continue
		}
		if rank(s.role(actor, obj)) == 0 {
			continue
		}
		if opt.View != "trash" && !s.objectVisibleInTreeLocked(obj) {
			continue
		}
		switch opt.View {
		case "trash":
			if obj.TrashedAt == nil {
				continue
			}
		case "starred":
			if obj.TrashedAt != nil || !obj.Starred {
				continue
			}
		case "recent":
			if obj.TrashedAt != nil {
				continue
			}
		default:
			if obj.TrashedAt != nil || obj.ParentID != opt.ParentID {
				continue
			}
		}
		if q != "" && !strings.Contains(strings.ToLower(obj.Name), q) {
			continue
		}
		out = append(out, detachedObject(obj))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].UpdatedAt.After(out[j].UpdatedAt) })
	return out, nil
}

func (s *Service) ListPage(actor string, opt ListOptions) (ObjectPage, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return ObjectPage{}, stateCallErr
	}
	defer releaseStateCall()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.pendingACLCollectionReadLocked(actor, opt.Product); err != nil {
		return ObjectPage{}, err
	}
	if err := s.pendingLifecycleCollectionReadLocked(actor, opt.Product); err != nil {
		return ObjectPage{}, err
	}
	if err := s.pendingStarCollectionReadLocked(actor, opt); err != nil {
		return ObjectPage{}, err
	}
	if err := s.pendingPermanentDeleteListLocked(opt); err != nil {
		return ObjectPage{}, err
	}
	if err := s.pendingErasePrepareProductLocked(opt.Product); err != nil {
		return ObjectPage{}, err
	}
	if opt.Limit == 0 {
		opt.Limit = 200
	}
	if opt.Limit < 1 || opt.Limit > 1000 {
		return ObjectPage{}, ErrInvalid
	}
	q := strings.ToLower(strings.TrimSpace(opt.Query))
	consistent := opt.Snapshot != ""
	if consistent {
		if opt.Snapshot == "begin" {
			if opt.Cursor != "" {
				return ObjectPage{}, ErrInvalid
			}
		} else if len(opt.Snapshot) != 67 || !strings.HasPrefix(opt.Snapshot, "v1_") || opt.Cursor == "" {
			return ObjectPage{}, ErrInvalid
		} else if _, err := hex.DecodeString(opt.Snapshot[3:]); err != nil || opt.Snapshot != strings.ToLower(opt.Snapshot) {
			return ObjectPage{}, ErrInvalid
		}
	}
	cursorError := ErrInvalid
	if consistent {
		cursorError = ErrListSnapshotChanged
	}
	var cursor Object
	if opt.Cursor != "" {
		var ok bool
		cursor, ok = s.state.Objects[opt.Cursor]
		if !ok || rank(s.role(actor, cursor)) == 0 {
			return ObjectPage{}, cursorError
		}
		if opt.Product != "" && cursor.Product != opt.Product {
			return ObjectPage{}, cursorError
		}
		switch opt.View {
		case "trash":
			if cursor.TrashedAt == nil {
				return ObjectPage{}, cursorError
			}
		case "starred":
			if cursor.TrashedAt != nil || !cursor.Starred {
				return ObjectPage{}, cursorError
			}
		case "recent":
			if cursor.TrashedAt != nil {
				return ObjectPage{}, cursorError
			}
		default:
			if cursor.TrashedAt != nil || cursor.ParentID != opt.ParentID {
				return ObjectPage{}, cursorError
			}
		}
		if q != "" && !strings.Contains(strings.ToLower(cursor.Name), q) {
			return ObjectPage{}, cursorError
		}
		if opt.View != "trash" && !s.objectVisibleInTreeLocked(cursor) {
			return ObjectPage{}, cursorError
		}
	}
	candidates := &objectPageHeap{}
	heap.Init(candidates)
	scanned := 0
	matched := 0
	var selectionDigest [sha256.Size]byte
	for _, obj := range s.state.Objects {
		scanned++
		if opt.Product != "" && obj.Product != opt.Product {
			continue
		}
		if rank(s.role(actor, obj)) == 0 {
			continue
		}
		if opt.View != "trash" && !s.objectVisibleInTreeLocked(obj) {
			continue
		}
		switch opt.View {
		case "trash":
			if obj.TrashedAt == nil {
				continue
			}
		case "starred":
			if obj.TrashedAt != nil || !obj.Starred {
				continue
			}
		case "recent":
			if obj.TrashedAt != nil {
				continue
			}
		default:
			if obj.TrashedAt != nil || obj.ParentID != opt.ParentID {
				continue
			}
		}
		if q != "" && !strings.Contains(strings.ToLower(obj.Name), q) {
			continue
		}
		if consistent {
			// Order-independent aggregation keeps the existing bounded heap even
			// for large folders. IDs make each selection member distinct.
			member := sha256.Sum256([]byte(obj.ID + "\x00" + obj.UpdatedAt.UTC().Format(time.RFC3339Nano)))
			for i := range selectionDigest {
				selectionDigest[i] ^= member[i]
			}
			matched++
		}
		if opt.Cursor != "" && !objectBefore(cursor, obj) {
			continue
		}
		if candidates.Len() < opt.Limit+1 {
			heap.Push(candidates, detachedObject(obj))
		} else if objectBefore(obj, (*candidates)[0]) {
			heap.Pop(candidates)
			heap.Push(candidates, detachedObject(obj))
		}
	}
	snapshot := ""
	if consistent {
		view := opt.View
		if view == "" {
			view = "files"
		}
		binding, _ := json.Marshal(struct {
			Actor, Product, Parent, View, Query, Digest string
			Count                                       int
		}{actor, opt.Product, opt.ParentID, view, q, hex.EncodeToString(selectionDigest[:]), matched})
		snapshot = "v1_" + hashBytes(binding)
		if opt.Snapshot != "begin" && opt.Snapshot != snapshot {
			return ObjectPage{}, ErrListSnapshotChanged
		}
	}
	items := append([]Object{}, (*candidates)...)
	sort.Slice(items, func(i, j int) bool { return objectBefore(items[i], items[j]) })
	more := len(items) > opt.Limit
	if more {
		items = items[:opt.Limit]
	}
	next := ""
	if more && len(items) > 0 {
		next = items[len(items)-1].ID
	}
	return ObjectPage{Items: items, NextCursor: next, Snapshot: snapshot, Limit: opt.Limit, Scanned: scanned}, nil
}

func (s *Service) CheckObjectProduct(actor, id, product string) error {
	return s.checkObjectProduct(actor, id, product, false)
}

// Share-management reads must not turn an unresolved ACL mutation into a
// definite product/permission rejection. Other routes keep their old contract.
func (s *Service) checkObjectProduct(actor, id, product string, unknownFirst bool) error {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return stateCallErr
	}
	defer releaseStateCall()
	if product != "cloud" && product != "docs" {
		return ErrDenied
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if unknownFirst && s.objectWriteErr != nil {
		return s.objectWriteErr
	}
	if candidate, ok := s.state.Objects[id]; ok && candidate.Product != product {
		return ErrDenied
	}
	obj, err := s.require(actor, id, 1)
	if err != nil {
		return err
	}
	if obj.Product != product {
		return ErrDenied
	}
	return nil
}

func objectBefore(a, b Object) bool {
	if !a.UpdatedAt.Equal(b.UpdatedAt) {
		return a.UpdatedAt.After(b.UpdatedAt)
	}
	return a.ID < b.ID
}

type objectPageHeap []Object

func (h objectPageHeap) Len() int           { return len(h) }
func (h objectPageHeap) Less(i, j int) bool { return objectBefore(h[j], h[i]) }
func (h objectPageHeap) Swap(i, j int)      { h[i], h[j] = h[j], h[i] }
func (h *objectPageHeap) Push(x any)        { *h = append(*h, x.(Object)) }
func (h *objectPageHeap) Pop() any          { old := *h; n := len(old); x := old[n-1]; *h = old[:n-1]; return x }

func (s *Service) Get(actor, id string) (Object, error) {
	return s.get(actor, "", id)
}

func (s *Service) get(actor, product, id string) (Object, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return Object{}, stateCallErr
	}
	defer releaseStateCall()
	s.mu.Lock()
	defer s.mu.Unlock()
	obj, err := s.requireInProduct(actor, product, id, 1)
	if err != nil {
		return Object{}, err
	}
	if err = s.pendingStarObjectReadLocked(id); err != nil {
		return Object{}, err
	}
	return obj, nil
}

func (s *Service) Content(actor, id string, version int) (Object, []byte, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return Object{}, nil, stateCallErr
	}
	defer releaseStateCall()
	return s.GetObjectVersion(context.Background(), actor, id, version)
}

func (s *Service) Versions(actor, id string) ([]Version, error) {
	return s.versions(actor, "", id)
}

func (s *Service) versions(actor, product, id string) ([]Version, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return nil, stateCallErr
	}
	defer releaseStateCall()
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.requireInProduct(actor, product, id, 1); err != nil {
		return nil, err
	}
	var v []Version
	for _, version := range s.state.Versions[id] {
		v = append(v, detachedVersion(version))
	}
	sort.Slice(v, func(i, j int) bool { return v[i].Number > v[j].Number })
	return v, nil
}

func (s *Service) RestoreVersion(actor, id string, number int) (Object, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return Object{}, stateCallErr
	}
	defer releaseStateCall()
	return s.restoreObjectVersion(context.Background(), actor, "", id, number, nil)
}

func (s *Service) SetStar(actor, id string, value bool) (Object, error) {
	return s.setStarInProduct(actor, "", id, value)
}

func (s *Service) setStarInProduct(actor, product, id string, value bool) (Object, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return Object{}, stateCallErr
	}
	defer releaseStateCall()
	if err := s.objectWriteFence(); err != nil {
		return Object{}, err
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return Object{}, err
	}
	defer s.unlockObjectState()
	obj, err := s.requireInProduct(actor, product, id, 2)
	if err != nil {
		return Object{}, err
	}
	before, err := snapshotObjectState(s.state)
	if err != nil {
		return Object{}, err
	}
	obj.Starred = value
	obj.UpdatedAt = s.cfg.Now()
	s.state.Objects[id] = detachedObject(obj)
	if err := s.persistObjectState(before, "object.star", actor, id, map[string]any{"starred": value}); err != nil {
		return Object{}, err
	}
	return obj, nil
}
func (s *Service) SetTrash(actor, id string, trash bool) (Object, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return Object{}, stateCallErr
	}
	defer releaseStateCall()
	return s.setTrash(context.Background(), actor, "", id, trash, nil)
}
func (s *Service) SetTrashOnce(ctx context.Context, actor, id string, trash bool, expected uint64, requestID string) (Object, error) {
	return s.setTrashOnceInProduct(ctx, actor, "", id, trash, expected, requestID)
}

func (s *Service) setTrashOnceInProduct(ctx context.Context, actor, product, id string, trash bool, expected uint64, requestID string) (Object, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return Object{}, stateCallErr
	}
	defer releaseStateCall()
	if ctx == nil || expected == 0 || !objectRequestID.MatchString(requestID) {
		return Object{}, ErrInvalid
	}
	action := "trash"
	if !trash {
		action = "restore-trash"
	}
	m := objectVersionMutation{requestID, ObjectMutationSelection{Action: action, ObjectID: id, ExpectedRevision: strconv.FormatUint(expected, 10)}}
	return s.setTrash(context.WithValue(ctx, objectVersionMutationKey{}, m), actor, product, id, trash, &expected)
}

func (s *Service) setTrashInProduct(ctx context.Context, actor, product, id string, trash bool, expected *uint64) (Object, error) {
	release, err := s.beginStateCall()
	if err != nil {
		return Object{}, err
	}
	defer release()
	return s.setTrash(ctx, actor, product, id, trash, expected)
}

func (s *Service) setTrash(ctx context.Context, actor, product, id string, trash bool, expected *uint64) (Object, error) {
	if err := s.objectWriteFence(); err != nil {
		return Object{}, err
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return Object{}, err
	}
	defer s.unlockObjectState()
	obj, err := s.requireInProduct(actor, product, id, 2)
	if err != nil {
		return Object{}, err
	}
	if original, e := s.originalVersionMutationLocked(ctx, actor, obj); e != nil || original {
		return obj, e
	}
	if expected != nil && (*expected == 0 || objectRevision(obj) != *expected) {
		return Object{}, ConflictError{Current: obj}
	}
	if objectRevision(obj) == ^uint64(0) {
		return Object{}, ErrInvalid
	}
	before, err := snapshotObjectState(s.state)
	if err != nil {
		return Object{}, err
	}
	now := s.cfg.Now()
	if trash {
		obj.TrashedAt = &now
	} else {
		obj.TrashedAt = nil
	}
	obj.UpdatedAt = now
	obj.Revision = objectRevision(obj) + 1
	s.state.Objects[id] = detachedObject(obj)
	if err = s.recordVersionMutationLocked(ctx, actor, obj); err != nil {
		return Object{}, err
	}
	action := "object.restore"
	if trash {
		action = "object.trash"
	}
	if err := s.persistObjectState(before, action, actor, id, nil); err != nil {
		return Object{}, err
	}
	return obj, nil
}

func (s *Service) DeleteObject(actor, id string) error {
	return s.deleteObjectInProduct(actor, "", id)
}

func (s *Service) deleteObjectInProduct(actor, product, id string) error {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return stateCallErr
	}
	defer releaseStateCall()
	if err := s.objectWriteFence(); err != nil {
		return err
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return err
	}
	defer s.unlockObjectState()
	obj, err := s.requireInProduct(actor, product, id, 3)
	if err != nil {
		return err
	}
	if obj.Owner != actor || obj.TrashedAt == nil {
		return ErrDenied
	}
	if s.storageTransitionUnresolvedLocked(id) {
		return errors.New("storage lifecycle transition must finish or be retried before permanent deletion")
	}
	if obj.Artifact != nil && obj.Artifact.Retention == "legal-hold" {
		return errors.New("legal hold prevents deletion")
	}
	if obj.Artifact != nil && obj.Artifact.RetentionEnds != nil && obj.Artifact.RetentionEnds.After(s.cfg.Now()) {
		return fmt.Errorf("retention prevents deletion until %s", obj.Artifact.RetentionEnds.UTC().Format(time.RFC3339))
	}
	for _, child := range s.state.Objects {
		if child.ParentID == id {
			return errors.New("folder must be empty before permanent deletion")
		}
	}
	before, err := json.Marshal(s.state)
	if err != nil {
		return err
	}
	for key, grant := range s.state.Grants {
		if grant.ObjectID == id {
			delete(s.state.Grants, key)
		}
	}
	for key, link := range s.state.Links {
		if link.ObjectID == id {
			delete(s.state.Links, key)
			delete(s.state.LinkTokenHashes, key)
		}
	}
	for key, request := range s.state.AccessRequests {
		if request.ObjectID == id {
			delete(s.state.AccessRequests, key)
		}
	}
	for key, presence := range s.state.Presence {
		if presence.ObjectID == id {
			delete(s.state.Presence, key)
		}
	}
	for key, transition := range s.state.StorageTransitions {
		if transition.ObjectID == id {
			delete(s.state.StorageTransitions, key)
		}
	}
	removedVersions := append([]Version(nil), s.state.Versions[id]...)
	s.settleStorageLocked(actor, obj.Product)
	delete(s.state.Comments, id)
	delete(s.state.Versions, id)
	delete(s.state.Objects, id)
	remaining := map[string]bool{}
	for _, versions := range s.state.Versions {
		for _, v := range versions {
			remaining[v.Hash+"\x00"+v.BlobPath] = true
		}
	}
	for _, upload := range s.state.MultipartUploads {
		for _, part := range upload.Parts {
			remaining[part.Hash+"\x00"+part.Ref] = true
		}
	}
	for _, upload := range s.state.DirectUploads {
		if upload.Status != "canceled" && upload.ProviderRef != "" {
			remaining[upload.ExpectedHash+"\x00"+upload.ProviderRef] = true
		}
	}
	unique := map[string]Version{}
	for _, v := range removedVersions {
		key := v.Hash + "\x00" + v.BlobPath
		if remaining[key] {
			continue
		}
		// Never create a second operation for a pending or entered original.
		existing := false
		for _, d := range s.state.BlobDeletions {
			if d.Hash == v.Hash && d.Ref == v.BlobPath && (d.Status == "pending" || d.Status == "provider-unknown") {
				existing = true
				break
			}
		}
		if !existing {
			unique[key] = v
		}
	}
	ids := make([]string, 0, len(unique))
	for _, v := range unique {
		now := s.cfg.Now()
		d := BlobDeletion{ID: newID("deletion"), OriginalObjectID: id, Product: obj.Product, Owner: actor, Hash: v.Hash, Ref: v.BlobPath, Status: "pending", RequestedAt: now, UpdatedAt: now}
		s.state.BlobDeletions[d.ID] = d
		ids = append(ids, d.ID)
	}
	if err := s.persistObjectState(before, "object.delete", actor, id, map[string]any{"product": obj.Product, "kind": obj.Kind, "name": obj.Name, "lastHash": obj.Hash, "logicalDeletion": true, "physicalDeletion": "attempted only after final content reference"}); err != nil {
		return err
	}
	pending := 0
	for _, deletionID := range ids {
		d := s.state.BlobDeletions[deletionID]
		// A concurrently borrowed blob or a newly committed reference keeps the
		// durable original pending; no provider call is made while it is held.
		if s.blobWrites[d.Hash] != 0 || s.blobDeletes[d.Hash] || s.storageHashUnresolvedLocked(d.Hash) || s.blobReferencedLocked(d.Ref, d.Hash, "") {
			continue
		}
		beforeAttempt, err := json.Marshal(s.state)
		if err != nil {
			return err
		}
		d.Status = "provider-unknown"
		d.Attempts++
		d.UpdatedAt = s.cfg.Now()
		d.LastError = "provider deletion entered; outcome requires original provider evidence"
		s.state.BlobDeletions[deletionID] = d
		if err := s.persistUnauditedSnapshotLocked(beforeAttempt, "blob.delete.entered", actor, deletionID); err != nil {
			return err
		}
		beforeResult := append([]byte(nil), s.objectCommittedSnapshot...)
		providerErr := s.cfg.ObjectStore.Delete(context.Background(), d.Ref, d.Hash)
		if providerErr == nil {
			d.Status = "completed"
			d.LastError = ""
		} else if providerErr == ErrProviderDeletionNotApplied {
			d.Status = "pending"
			d.LastError = "provider confirmed deletion was not applied; retry remains available"
		}
		if d.Status != "completed" {
			pending++
		}
		s.state.BlobDeletions[deletionID] = d
		if err := s.persistUnauditedSnapshotLocked(beforeResult, "blob.delete.result", actor, deletionID); err != nil {
			return errors.Join(providerErr, err)
		}
	}
	if pending > 0 {
		return DeletionPendingError{Count: pending}
	}
	return nil
}

func (s *Service) BlobDeletions(actor, product string) ([]BlobDeletion, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return nil, stateCallErr
	}
	defer releaseStateCall()
	if !validAccount(actor) || (product != "cloud" && product != "docs") {
		return nil, ErrInvalid
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.pendingErasureObservationLocked(actor); err != nil {
		return nil, err
	}
	if err := s.pendingPermanentDeleteAuditLocked(actor); err != nil {
		return nil, err
	}
	out := []BlobDeletion{}
	for _, d := range s.state.BlobDeletions {
		if d.Owner == actor && d.Product == product {
			copy := d
			copy.Ref = ""
			copy.LastError = strings.TrimSpace(copy.LastError)
			out = append(out, copy)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].UpdatedAt.After(out[j].UpdatedAt) })
	return out, nil
}

func (s *Service) RetryBlobDeletion(ctx context.Context, actor, product, id string) (BlobDeletion, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return BlobDeletion{}, stateCallErr
	}
	defer releaseStateCall()
	if err := s.objectWriteFence(); err != nil {
		return BlobDeletion{}, err
	}
	if product != "cloud" && product != "docs" {
		return BlobDeletion{}, ErrInvalid
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return BlobDeletion{}, err
	}
	defer s.unlockObjectState()
	d, ok := s.state.BlobDeletions[id]
	if !ok {
		return BlobDeletion{}, ErrNotFound
	}
	if d.Owner != actor || d.Product != product {
		return BlobDeletion{}, ErrDenied
	}
	if d.Status == "completed" {
		d.Ref = ""
		return d, nil
	}
	if d.Status != "pending" {
		return BlobDeletion{}, ErrProviderDeletionUnknown
	}
	if s.blobWrites[d.Hash] != 0 || s.blobDeletes[d.Hash] || s.storageHashUnresolvedLocked(d.Hash) || s.blobReferencedLocked(d.Ref, d.Hash, "") {
		return BlobDeletion{}, ErrInvalid
	}
	beforeAttempt, err := json.Marshal(s.state)
	if err != nil {
		return BlobDeletion{}, err
	}
	d.Attempts++
	d.UpdatedAt = s.cfg.Now()
	d.Status = "provider-unknown"
	d.LastError = "provider deletion entered; outcome requires original provider evidence"
	s.state.BlobDeletions[id] = d
	if receipt, ok := s.state.DataErasures[d.ErasureID]; ok {
		receipt.Status = "logical-erasure-complete-provider-deletion-unknown"
		s.state.DataErasures[d.ErasureID] = receipt
	}
	if err := s.persistUnauditedSnapshotLocked(beforeAttempt, "blob.delete.entered", "sha256:"+hashBytes([]byte(actor)), id); err != nil {
		return BlobDeletion{}, err
	}
	beforeResult := append([]byte(nil), s.objectCommittedSnapshot...)
	providerErr := s.cfg.ObjectStore.Delete(ctx, d.Ref, d.Hash)
	if providerErr == ErrProviderDeletionNotApplied {
		d.Status = "pending"
		d.LastError = "provider confirmed deletion was not applied; retry remains available"
	} else if providerErr != nil {
		d.LastError = "provider deletion outcome unknown; original provider evidence required"
	} else {
		d.Status = "completed"
		d.LastError = ""
	}
	s.state.BlobDeletions[id] = d
	if d.Status == "completed" && d.ErasureID != "" {
		if receipt, ok := s.state.DataErasures[d.ErasureID]; ok && receipt.PendingBlobs > 0 {
			receipt.PendingBlobs--
			receipt.CompletedBlobs++
			receipt.UpdatedAt = d.UpdatedAt
			if receipt.PendingBlobs == 0 {
				receipt.Status = "logical-erasure-complete-known-provider-deletions-complete"
			}
			s.state.DataErasures[d.ErasureID] = receipt
		}
	}
	if d.Status == "completed" && d.ErasureID != "" {
		delete(s.state.BlobDeletions, id)
	}
	if receipt, ok := s.state.DataErasures[d.ErasureID]; ok && receipt.PendingBlobs > 0 {
		receipt.Status = "logical-erasure-complete-provider-deletion-pending"
		for _, pending := range s.state.BlobDeletions {
			if pending.ErasureID == d.ErasureID && pending.Status == "provider-unknown" {
				receipt.Status = "logical-erasure-complete-provider-deletion-unknown"
				break
			}
		}
		s.state.DataErasures[d.ErasureID] = receipt
	}
	if d.ErasureID != "" {
		if err := s.persistUnauditedSnapshotLocked(beforeResult, "blob.delete.result", "sha256:"+hashBytes([]byte(actor)), id); err != nil {
			return BlobDeletion{}, errors.Join(providerErr, err)
		}
		ownerHash := hashBytes([]byte(actor))
		go func() {
			_ = s.cfg.TrustSink.Record(context.Background(), TrustEvent{Actor: "sha256:" + ownerHash, Action: "account.product-data.provider-delete.retry", At: d.UpdatedAt, Details: map[string]any{"product": product, "receiptId": d.ErasureID, "status": d.Status, "attempts": d.Attempts}})
		}()
	} else if err := s.persistObjectState(beforeResult, "blob.delete.retry", actor, "", map[string]any{"product": d.Product, "deletionId": id, "status": d.Status, "attempts": d.Attempts}); err != nil {
		return BlobDeletion{}, errors.Join(providerErr, err)
	}
	d.Ref = ""
	if providerErr != nil && providerErr != ErrProviderDeletionNotApplied {
		return d, errors.Join(ErrProviderDeletionUnknown, providerErr)
	}
	return d, nil
}

func (s *Service) ExportOwnedData(ctx context.Context, actor, product string) ([]byte, ExportManifest, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return nil, ExportManifest{}, stateCallErr
	}
	defer releaseStateCall()
	if !validAccount(actor) || (product != "cloud" && product != "docs") {
		return nil, ExportManifest{}, ErrInvalid
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.pendingLifecycleTransitionsReadLocked(actor, product, ""); err != nil {
		return nil, ExportManifest{}, err
	}
	if err := s.pendingStarExportReadLocked(actor, product); err != nil {
		return nil, ExportManifest{}, err
	}
	if err := s.pendingAccessExportReadLocked(actor, product); err != nil {
		return nil, ExportManifest{}, err
	}
	if err := s.pendingEgressAuditReadLocked(actor, product); err != nil {
		return nil, ExportManifest{}, err
	}
	if err := s.pendingExportAuditReadLocked(actor); err != nil {
		return nil, ExportManifest{}, err
	}
	if err := s.pendingDeletionAuditLocked(actor); err != nil {
		return nil, ExportManifest{}, err
	}
	if err := s.pendingPermanentDeleteAuditLocked(actor); err != nil {
		return nil, ExportManifest{}, err
	}
	if err := s.pendingErasePrepareProductLocked(product); err != nil {
		return nil, ExportManifest{}, err
	}
	manifest := ExportManifest{SchemaVersion: 1, Authority: "YNX Cloud owner metadata and verified object bytes", Source: "ynx-cloudd", AsOf: s.cfg.Now(), Owner: actor, Product: product, Objects: []Object{}, Versions: []Version{}, Grants: []Grant{}, StorageTransitions: []StorageTransition{}, Audit: []AuditEvent{}, Files: []ExportFile{}}
	owned := map[string]bool{}
	for _, obj := range s.state.Objects {
		if obj.Owner == actor && obj.Product == product {
			manifest.Objects = append(manifest.Objects, detachedObject(obj))
			owned[obj.ID] = true
		}
	}
	sort.Slice(manifest.Objects, func(i, j int) bool { return manifest.Objects[i].ID < manifest.Objects[j].ID })
	for _, g := range s.state.Grants {
		if owned[g.ObjectID] {
			manifest.Grants = append(manifest.Grants, detachedGrant(g))
		}
	}
	for _, transition := range s.state.StorageTransitions {
		if transition.Owner == actor && transition.Product == product && owned[transition.ObjectID] {
			manifest.StorageTransitions = append(manifest.StorageTransitions, transition)
		}
	}
	sort.Slice(manifest.StorageTransitions, func(i, j int) bool { return manifest.StorageTransitions[i].ID < manifest.StorageTransitions[j].ID })
	for _, e := range s.state.Audit {
		if auditProduct(e, s.state.Objects) == product && (e.Actor == actor || owned[e.ObjectID]) {
			manifest.Audit = append(manifest.Audit, detachedAuditEvent(e))
		}
	}
	var out bytes.Buffer
	zw := zip.NewWriter(&out)
	for _, obj := range manifest.Objects {
		versions := append([]Version(nil), s.state.Versions[obj.ID]...)
		sort.Slice(versions, func(i, j int) bool { return versions[i].Number < versions[j].Number })
		for _, v := range versions {
			body, err := s.cfg.ObjectStore.Get(ctx, v.BlobPath, v.Hash)
			if err != nil {
				_ = zw.Close()
				return nil, ExportManifest{}, fmt.Errorf("export object %s version %d: %w", obj.ID, v.Number, err)
			}
			if int64(len(body)) != v.Size || hashBytes(body) != v.Hash {
				_ = zw.Close()
				return nil, ExportManifest{}, errors.New("export source integrity mismatch")
			}
			name := fmt.Sprintf("objects/%s/versions/%06d.bin", obj.ID, v.Number)
			w, err := zw.Create(name)
			if err != nil {
				return nil, ExportManifest{}, err
			}
			if _, err = w.Write(body); err != nil {
				return nil, ExportManifest{}, err
			}
			manifest.Versions = append(manifest.Versions, detachedVersion(v))
			manifest.Files = append(manifest.Files, ExportFile{ObjectID: obj.ID, Version: v.Number, Path: name, Hash: v.Hash, Bytes: v.Size})
		}
	}
	metadata, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return nil, ExportManifest{}, err
	}
	w, err := zw.Create("manifest.json")
	if err != nil {
		return nil, ExportManifest{}, err
	}
	if _, err = w.Write(metadata); err != nil {
		return nil, ExportManifest{}, err
	}
	if err = zw.Close(); err != nil {
		return nil, ExportManifest{}, err
	}
	if s.objectWriteErr != nil {
		return out.Bytes(), manifest, nil
	}
	before, err := snapshotObjectState(s.state)
	if err != nil {
		return nil, ExportManifest{}, err
	}
	if err := s.persistObjectState(before, "data.export", actor, "", map[string]any{"product": product, "objects": len(manifest.Objects), "versions": len(manifest.Versions), "bytes": out.Len()}); err != nil {
		return nil, ExportManifest{}, err
	}
	return out.Bytes(), manifest, nil
}

func containsAccount(value any, account string) bool {
	switch v := value.(type) {
	case string:
		return v == account
	case []string:
		for _, item := range v {
			if item == account {
				return true
			}
		}
	case []any:
		for _, item := range v {
			if containsAccount(item, account) {
				return true
			}
		}
	case map[string]any:
		for _, item := range v {
			if containsAccount(item, account) {
				return true
			}
		}
	}
	return false
}

// EraseProductData atomically removes the control-plane data associated with one
// Wallet account and product before attempting provider deletion. Provider
// failures remain explicit, retryable BlobDeletion records and never turn the
// receipt into a physical-erasure claim.
func (s *Service) EraseProductData(ctx context.Context, actor, product string) (DataErasureReceipt, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return DataErasureReceipt{}, stateCallErr
	}
	defer releaseStateCall()
	if err := s.objectWriteFence(); err != nil {
		return DataErasureReceipt{}, err
	}
	if !validAccount(actor) || (product != "cloud" && product != "docs") {
		return DataErasureReceipt{}, ErrInvalid
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return DataErasureReceipt{}, err
	}
	defer s.mu.Unlock()
	now := s.cfg.Now()
	owned := map[string]bool{}
	for id, obj := range s.state.Objects {
		if obj.Owner != actor || obj.Product != product {
			continue
		}
		if s.storageTransitionUnresolvedLocked(id) {
			return DataErasureReceipt{}, errors.New("storage lifecycle transition must finish or be retried before product data erasure")
		}
		if obj.Artifact != nil && obj.Artifact.Retention == "legal-hold" {
			return DataErasureReceipt{}, errors.New("legal hold prevents product data erasure")
		}
		if obj.Artifact != nil && obj.Artifact.RetentionEnds != nil && obj.Artifact.RetentionEnds.After(now) {
			return DataErasureReceipt{}, fmt.Errorf("retention prevents product data erasure until %s", obj.Artifact.RetentionEnds.UTC().Format(time.RFC3339))
		}
		owned[id] = true
	}
	for _, upload := range s.state.MultipartUploads {
		if upload.Owner == actor && upload.Product == product && s.multipartPartUnresolvedForUploadLocked(upload.ID) {
			return DataErasureReceipt{}, errors.New("original multipart part outcome must be resolved before product data erasure")
		}
		if upload.Owner == actor && upload.Product == product && upload.Status == "completing" {
			return DataErasureReceipt{}, errors.New("multipart completion must finish before product data erasure")
		}
		if upload.Owner == actor && upload.Product == product && upload.Artifact != nil && (upload.Artifact.Retention == "legal-hold" || (upload.Artifact.RetentionEnds != nil && upload.Artifact.RetentionEnds.After(now))) {
			return DataErasureReceipt{}, errors.New("active multipart artifact retention prevents product data erasure")
		}
	}
	for _, upload := range s.state.DirectUploads {
		if upload.Owner == actor && upload.Product == product && (upload.Status == "verifying" || upload.Status == "cancel-pending-provider-delete") {
			return DataErasureReceipt{}, errors.New("direct upload provider operation must be resolved before product data erasure")
		}
		if upload.Owner == actor && upload.Product == product && upload.Artifact != nil && (upload.Artifact.Retention == "legal-hold" || (upload.Artifact.RetentionEnds != nil && upload.Artifact.RetentionEnds.After(now))) {
			return DataErasureReceipt{}, errors.New("active direct-upload artifact retention prevents product data erasure")
		}
	}

	before, err := json.Marshal(s.state)
	if err != nil {
		return DataErasureReceipt{}, err
	}
	deleted := map[string]int{}
	cancelJobIDs := []string{}
	type deletionTarget struct{ ref, hash string }
	targets := map[string]deletionTarget{}
	addTarget := func(ref, hash string) {
		if ref != "" && len(hash) == 64 {
			targets[ref+"\x00"+hash] = deletionTarget{ref: ref, hash: hash}
		}
	}
	s.settleStorageLocked(actor, product)
	for id := range owned {
		deleted["objects"]++
		for _, version := range s.state.Versions[id] {
			deleted["versions"]++
			addTarget(version.BlobPath, version.Hash)
		}
		delete(s.state.Objects, id)
		delete(s.state.Versions, id)
	}
	pseudonym := "sha256:" + hashBytes([]byte(actor))
	for objectID, versions := range s.state.Versions {
		if objectProduct := s.state.Objects[objectID].Product; objectProduct == product {
			for i := range versions {
				if versions[i].Author == actor {
					versions[i].Author = pseudonym
					deleted["versionAuthorsPseudonymized"]++
				}
			}
			s.state.Versions[objectID] = versions
		}
	}
	objectProduct := func(id string) string {
		if owned[id] {
			return product
		}
		return s.state.Objects[id].Product
	}
	for id, grant := range s.state.Grants {
		if owned[grant.ObjectID] || (objectProduct(grant.ObjectID) == product && (grant.Principal == actor || grant.CreatedBy == actor)) {
			delete(s.state.Grants, id)
			deleted["grants"]++
		}
	}
	for id, link := range s.state.Links {
		if owned[link.ObjectID] || (objectProduct(link.ObjectID) == product && link.CreatedBy == actor) {
			delete(s.state.Links, id)
			delete(s.state.LinkTokenHashes, id)
			deleted["shareLinks"]++
		}
	}
	for id, request := range s.state.AccessRequests {
		if owned[request.ObjectID] || (objectProduct(request.ObjectID) == product && (request.Requester == actor || request.DecidedBy == actor)) {
			delete(s.state.AccessRequests, id)
			deleted["accessRequests"]++
		}
	}
	for objectID, comments := range s.state.Comments {
		if owned[objectID] {
			deleted["comments"] += len(comments)
			delete(s.state.Comments, objectID)
			continue
		}
		if objectProduct(objectID) != product {
			continue
		}
		kept := comments[:0]
		for _, comment := range comments {
			if comment.Author == actor {
				deleted["comments"]++
				continue
			}
			mentions := comment.Mentions[:0]
			for _, mention := range comment.Mentions {
				if mention == actor {
					deleted["mentions"]++
					continue
				}
				mentions = append(mentions, mention)
			}
			comment.Mentions = mentions
			kept = append(kept, comment)
		}
		s.state.Comments[objectID] = kept
	}
	for key, presence := range s.state.Presence {
		if owned[presence.ObjectID] || (objectProduct(presence.ObjectID) == product && presence.Actor == actor) {
			delete(s.state.Presence, key)
			deleted["presence"]++
		}
	}
	for id, job := range s.state.AIJobs {
		referencesErasedObject := false
		for _, objectID := range job.ObjectIDs {
			if owned[objectID] {
				referencesErasedObject = true
				break
			}
		}
		if job.Product == product && (job.Actor == actor || referencesErasedObject) {
			cancelJobIDs = append(cancelJobIDs, id)
			delete(s.state.AIJobs, id)
			deleted["aiJobs"]++
		}
	}
	for token, session := range s.state.Sessions {
		if session.Account == actor && session.Product == product {
			delete(s.state.Sessions, token)
			deleted["sessions"]++
		}
	}
	for id, challenge := range s.state.WalletChallenges {
		if challenge.Product == product && challenge.Challenge.Account == actor {
			delete(s.state.WalletChallenges, id)
			deleted["walletChallenges"]++
		}
	}
	for id, upload := range s.state.MultipartUploads {
		if upload.Owner == actor && upload.Product == product {
			for _, part := range upload.Parts {
				addTarget(part.Ref, part.Hash)
			}
			delete(s.state.MultipartUploads, id)
			deleted["multipartUploads"]++
		}
	}
	for id, upload := range s.state.DirectUploads {
		if upload.Owner == actor && upload.Product == product {
			addTarget(upload.ProviderRef, upload.ExpectedHash)
			delete(s.state.DirectUploads, id)
			deleted["directUploads"]++
		}
	}
	for id, transition := range s.state.StorageTransitions {
		if transition.Owner == actor && transition.Product == product {
			delete(s.state.StorageTransitions, id)
			deleted["storageTransitions"]++
		}
	}
	for id, deletion := range s.state.BlobDeletions {
		if deletion.Owner == actor && deletion.Product == product && deletion.Status == "completed" {
			delete(s.state.BlobDeletions, id)
			deleted["completedDeletionRecords"]++
		}
	}
	keptAudit := s.state.Audit[:0]
	for _, event := range s.state.Audit {
		eventProduct := auditProduct(event, s.state.Objects)
		if owned[event.ObjectID] || (eventProduct == product && (event.Actor == actor || containsAccount(event.Details, actor))) {
			deleted["auditEvents"]++
			continue
		}
		keptAudit = append(keptAudit, event)
	}
	s.state.Audit = keptAudit
	delete(s.state.Usage, usageKey(actor, product))
	deleted["usageLedgers"] = 1

	remaining := map[string]bool{}
	for _, versions := range s.state.Versions {
		for _, version := range versions {
			remaining[version.BlobPath+"\x00"+version.Hash] = true
		}
	}
	for _, upload := range s.state.MultipartUploads {
		for _, part := range upload.Parts {
			remaining[part.Ref+"\x00"+part.Hash] = true
		}
	}
	for _, upload := range s.state.DirectUploads {
		if upload.ProviderRef != "" {
			remaining[upload.ProviderRef+"\x00"+upload.ExpectedHash] = true
		}
	}
	shared := 0
	newDeletionIDs := []string{}
	receiptID := newID("erasure")
	for key, target := range targets {
		if remaining[key] || s.blobWrites[target.hash] != 0 || s.blobDeletes[target.hash] || s.storageHashUnresolvedLocked(target.hash) {
			shared++
			continue
		}
		deletion := BlobDeletion{ID: newID("deletion"), ErasureID: receiptID, Product: product, Owner: actor, Hash: target.hash, Ref: target.ref, Status: "pending", RequestedAt: now, UpdatedAt: now, LastError: "provider deletion queued by product data erasure"}
		s.state.BlobDeletions[deletion.ID] = deletion
		newDeletionIDs = append(newDeletionIDs, deletion.ID)
	}
	ownerHash := hashBytes([]byte(actor))
	pendingBeforeAttempts := 0
	for _, deletion := range s.state.BlobDeletions {
		if deletion.Owner == actor && deletion.Product == product && deletion.Status == "pending" {
			pendingBeforeAttempts++
		}
	}
	receipt := DataErasureReceipt{SchemaVersion: 1, ID: receiptID, OwnerHash: ownerHash, Product: product, Status: "logical-erasure-complete-provider-deletion-pending", Source: "ynx-cloudd", Authority: "YNX control-plane logical erasure and observed provider deletion attempts", RequestedAt: now, UpdatedAt: now, Deleted: deleted, PendingBlobs: pendingBeforeAttempts, Retained: map[string]string{"erasureReceipt": "hashed owner identifier and aggregate counts retained for accountability", "securityNonces": "opaque replay-prevention digests expire independently", "pendingProviderDeletionRecords": "raw owner authorization is retained only while a known provider deletion is pending, then removed"}, Coverage: "product-scoped control-plane state and known provider references; provider-native replicas, backups, legal retention, and external systems require their own evidence"}
	receipt.Retained["objectRequestTombstones"] = "opaque scoped request digests, input fingerprints and original object IDs retained to prevent deleted uploads being recreated by old retries; no content, filenames, account or tokens retained in these records"
	if shared > 0 {
		receipt.Retained["sharedContentReferences"] = fmt.Sprintf("%d content reference(s) remain because another object still uses the exact provider ref and hash", shared)
	}
	s.state.DataErasures[receipt.ID] = receipt
	if err := s.persistUnauditedSnapshotLocked(before, "data.erase.prepare", "sha256:"+ownerHash, receipt.ID); err != nil {
		return DataErasureReceipt{}, err
	}
	for _, id := range cancelJobIDs {
		if cancel := s.cancels[id]; cancel != nil {
			cancel()
			delete(s.cancels, id)
		}
	}

	for _, id := range newDeletionIDs {
		deletion := s.state.BlobDeletions[id]
		beforeAttempt := append([]byte(nil), s.objectCommittedSnapshot...)
		deletion.Attempts = 1
		deletion.UpdatedAt = s.cfg.Now()
		deletion.Status = "provider-unknown"
		deletion.LastError = "provider deletion entered; outcome requires original provider evidence"
		s.state.BlobDeletions[id] = deletion
		receipt.Status = "logical-erasure-complete-provider-deletion-unknown"
		s.state.DataErasures[receipt.ID] = receipt
		if err := s.persistUnauditedSnapshotLocked(beforeAttempt, "data.erase.delete.entered", "sha256:"+ownerHash, id); err != nil {
			return DataErasureReceipt{}, err
		}
		if err := s.cfg.ObjectStore.Delete(ctx, deletion.Ref, deletion.Hash); err == ErrProviderDeletionNotApplied {
			deletion.Status = "pending"
			deletion.LastError = "provider confirmed deletion was not applied; retry remains available"
		} else if err != nil {
			deletion.LastError = "provider deletion outcome unknown; original provider evidence required"
		} else {
			deletion.Status = "completed"
			deletion.LastError = ""
			receipt.CompletedBlobs++
		}
		if deletion.Status == "completed" {
			delete(s.state.BlobDeletions, id)
		} else {
			s.state.BlobDeletions[id] = deletion
		}
	}
	receipt.PendingBlobs = 0
	providerUnknown := false
	for _, deletion := range s.state.BlobDeletions {
		if deletion.Owner == actor && deletion.Product == product && (deletion.Status == "pending" || deletion.Status == "provider-unknown") {
			receipt.PendingBlobs++
			providerUnknown = providerUnknown || deletion.Status == "provider-unknown"
		}
	}
	if receipt.PendingBlobs == 0 {
		receipt.Status = "logical-erasure-complete-known-provider-deletions-complete"
	} else if providerUnknown {
		receipt.Status = "logical-erasure-complete-provider-deletion-unknown"
	} else {
		receipt.Status = "logical-erasure-complete-provider-deletion-pending"
	}
	receipt.UpdatedAt = s.cfg.Now()
	s.state.DataErasures[receipt.ID] = receipt
	if err := s.persistUnauditedSnapshotLocked(append([]byte(nil), s.objectCommittedSnapshot...), "data.erase.result", "sha256:"+ownerHash, receipt.ID); err != nil {
		return DataErasureReceipt{}, err
	}
	go func() {
		_ = s.cfg.TrustSink.Record(context.Background(), TrustEvent{Actor: "sha256:" + ownerHash, Action: "account.product-data.erase", At: receipt.UpdatedAt, Details: map[string]any{"product": product, "receiptId": receipt.ID, "status": receipt.Status, "pendingBlobs": receipt.PendingBlobs}})
	}()
	return detachedErasureReceipt(receipt), nil
}

func (s *Service) DataErasureReceipts(actor, product string) ([]DataErasureReceipt, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return nil, stateCallErr
	}
	defer releaseStateCall()
	if !validAccount(actor) || (product != "cloud" && product != "docs") {
		return nil, ErrInvalid
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.pendingErasureObservationLocked(actor); err != nil {
		return nil, err
	}
	want := hashBytes([]byte(actor))
	out := []DataErasureReceipt{}
	for _, receipt := range s.state.DataErasures {
		if receipt.OwnerHash == want && receipt.Product == product {
			out = append(out, detachedErasureReceipt(receipt))
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].RequestedAt.After(out[j].RequestedAt) })
	return out, nil
}

func (s *Service) Grant(actor, id, principal, role string, expires *time.Time) (Grant, error) {
	return s.grantInProduct(actor, "", id, principal, role, expires)
}

func (s *Service) grantInProduct(actor, product, id, principal, role string, expires *time.Time) (Grant, error) {
	if expires != nil {
		value := *expires
		expires = &value
	}
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return Grant{}, stateCallErr
	}
	defer releaseStateCall()
	if err := s.objectWriteFence(); err != nil {
		return Grant{}, err
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return Grant{}, err
	}
	defer s.unlockObjectState()
	obj, err := s.requireInProduct(actor, product, id, 3)
	if err != nil {
		return Grant{}, err
	}
	if !validAccount(principal) || (role != "viewer" && role != "editor") || principal == obj.Owner || (expires != nil && !expires.After(s.cfg.Now())) {
		return Grant{}, ErrInvalid
	}
	before, err := snapshotObjectState(s.state)
	if err != nil {
		return Grant{}, err
	}
	g := s.publishGrantLocked(actor, id, principal, role, expires)
	if err := s.persistObjectState(before, "permission.grant", actor, id, map[string]any{"principal": principal, "role": role, "expiresAt": grantExpiryDetail(expires)}); err != nil {
		return Grant{}, err
	}
	return g, nil
}

// Caller holds s.mu and has performed the normal owner and input checks.
func (s *Service) publishGrantLocked(actor, id, principal, role string, expires *time.Time) Grant {
	g := Grant{ID: newID("grant"), ObjectID: id, Principal: principal, Role: role, CreatedBy: actor, CreatedAt: s.cfg.Now(), ExpiresAt: expires}
	s.state.Grants[g.ID] = detachedGrant(g)
	return detachedGrant(g)
}

func detachedGrant(g Grant) Grant {
	if g.ExpiresAt != nil {
		at := *g.ExpiresAt
		g.ExpiresAt = &at
	}
	if g.RevokedAt != nil {
		at := *g.RevokedAt
		g.RevokedAt = &at
	}
	return g
}

func grantExpiryDetail(expires *time.Time) any {
	if expires == nil {
		return nil
	}
	return *expires
}
func (s *Service) RevokeGrant(actor, id, grantID string) (Grant, error) {
	return s.revokeGrantInProduct(actor, "", id, grantID)
}

func (s *Service) revokeGrantInProduct(actor, product, id, grantID string) (Grant, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return Grant{}, stateCallErr
	}
	defer releaseStateCall()
	if err := s.objectWriteFence(); err != nil {
		return Grant{}, err
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return Grant{}, err
	}
	defer s.unlockObjectState()
	if _, err := s.requireInProduct(actor, product, id, 3); err != nil {
		return Grant{}, err
	}
	g, ok := s.state.Grants[grantID]
	if !ok || g.ObjectID != id {
		return Grant{}, ErrNotFound
	}
	before, err := snapshotObjectState(s.state)
	if err != nil {
		return Grant{}, err
	}
	now := s.cfg.Now()
	g.RevokedAt = &now
	s.state.Grants[grantID] = g
	if err := s.persistObjectState(before, "permission.revoke", actor, id, map[string]any{"grantId": grantID}); err != nil {
		return Grant{}, err
	}
	return detachedGrant(g), nil
}
func (s *Service) Grants(actor, id string) ([]Grant, error) {
	return s.grantsInProduct(actor, "", id)
}

func (s *Service) grantsInProduct(actor, product, id string) ([]Grant, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return nil, stateCallErr
	}
	defer releaseStateCall()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.objectWriteErr != nil {
		return nil, s.objectWriteErr
	}
	if _, err := s.requireInProduct(actor, product, id, 3); err != nil {
		return nil, err
	}
	out := []Grant{}
	for _, g := range s.state.Grants {
		if g.ObjectID == id {
			out = append(out, detachedGrant(g))
		}
	}
	return out, nil
}

func (s *Service) CreateLink(actor, id, role string, expires time.Time) (ShareLink, string, error) {
	return s.createLinkInProduct(actor, "", id, role, expires)
}

func (s *Service) createLinkInProduct(actor, product, id, role string, expires time.Time) (ShareLink, string, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return ShareLink{}, "", stateCallErr
	}
	defer releaseStateCall()
	if err := s.objectWriteFence(); err != nil {
		return ShareLink{}, "", err
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return ShareLink{}, "", err
	}
	defer s.unlockObjectState()
	if _, err := s.requireInProduct(actor, product, id, 3); err != nil {
		return ShareLink{}, "", err
	}
	if role != "viewer" || !expires.After(s.cfg.Now()) || expires.After(s.cfg.Now().Add(30*24*time.Hour)) {
		return ShareLink{}, "", ErrInvalid
	}
	before, err := snapshotObjectState(s.state)
	if err != nil {
		return ShareLink{}, "", err
	}
	token := newID("share")
	l := s.publishShareLinkLocked(actor, id, hashBytes([]byte(token)), role, expires)
	if err := s.persistObjectState(before, "link.create", actor, id, map[string]any{"linkId": l.ID, "expiresAt": expires}); err != nil {
		return ShareLink{}, "", err
	}
	return l, token, nil
}
func (s *Service) RevokeLink(actor, id, linkID string) (ShareLink, error) {
	return s.revokeLinkInProduct(actor, "", id, linkID)
}

func (s *Service) revokeLinkInProduct(actor, product, id, linkID string) (ShareLink, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return ShareLink{}, stateCallErr
	}
	defer releaseStateCall()
	if err := s.objectWriteFence(); err != nil {
		return ShareLink{}, err
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return ShareLink{}, err
	}
	defer s.unlockObjectState()
	if _, err := s.requireInProduct(actor, product, id, 3); err != nil {
		return ShareLink{}, err
	}
	l, ok := s.state.Links[linkID]
	if !ok || l.ObjectID != id {
		return ShareLink{}, ErrNotFound
	}
	before, err := snapshotObjectState(s.state)
	if err != nil {
		return ShareLink{}, err
	}
	now := s.cfg.Now()
	l.RevokedAt = &now
	s.state.Links[linkID] = l
	if err := s.persistObjectState(before, "link.revoke", actor, id, map[string]any{"linkId": linkID}); err != nil {
		return ShareLink{}, err
	}
	return detachedShareLink(l), nil
}

func (s *Service) Links(actor, id string) ([]ShareLink, error) {
	return s.linksInProduct(actor, "", id)
}

func (s *Service) linksInProduct(actor, product, id string) ([]ShareLink, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return nil, stateCallErr
	}
	defer releaseStateCall()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.objectWriteErr != nil {
		return nil, s.objectWriteErr
	}
	if _, err := s.requireInProduct(actor, product, id, 3); err != nil {
		return nil, err
	}
	out := []ShareLink{}
	for _, link := range s.state.Links {
		if link.ObjectID == id {
			out = append(out, detachedShareLink(link))
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.After(out[j].CreatedAt) })
	return out, nil
}
func (s *Service) ResolveLink(token string) (Object, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return Object{}, stateCallErr
	}
	defer releaseStateCall()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.objectWriteErr != nil {
		return Object{}, s.objectWriteErr
	}
	h := hashBytes([]byte(token))
	for _, l := range s.state.Links {
		if s.linkTokenHashLocked(l) == h && l.Role == "viewer" && l.RevokedAt == nil && l.ExpiresAt.After(s.cfg.Now()) {
			o, ok := s.state.Objects[l.ObjectID]
			if ok && s.objectVisibleInTreeLocked(o) {
				version, binding, err := s.originalLinkVersionLocked(l)
				if err != nil {
					return Object{}, err
				}
				if version != nil {
					o.Version, o.Size, o.Hash, o.MIME, o.UpdatedAt = version.Number, version.Size, version.Hash, version.MIME, version.CreatedAt
					o.Binding = version.Binding
					if binding != nil {
						o.Binding = binding
					}
					syncObjectStorageSummary(&o, *version)
				}
				return detachedObject(o), nil
			}
		}
	}
	return Object{}, ErrDenied
}

func (s *Service) ResolveLinkContent(token string) (Object, []byte, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return Object{}, nil, stateCallErr
	}
	defer releaseStateCall()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.objectWriteErr != nil {
		return Object{}, nil, s.objectWriteErr
	}
	h := hashBytes([]byte(token))
	for _, link := range s.state.Links {
		if s.linkTokenHashLocked(link) != h || link.Role != "viewer" || link.RevokedAt != nil || !link.ExpiresAt.After(s.cfg.Now()) {
			continue
		}
		object, ok := s.state.Objects[link.ObjectID]
		if !ok || !s.objectVisibleInTreeLocked(object) || object.Kind == KindFolder {
			return Object{}, nil, ErrNotFound
		}
		selected, binding, err := s.originalLinkVersionLocked(link)
		if err != nil {
			return Object{}, nil, err
		}
		if selected == nil {
			for _, version := range s.state.Versions[object.ID] {
				if version.Number == object.Version {
					selected = &version
					break
				}
			}
		}
		if selected == nil {
			return Object{}, nil, ErrNotFound
		}
		resolved, body, err := s.readObjectVersionLocked(context.Background(), object, *selected)
		if err != nil {
			return Object{}, nil, err
		}
		if binding != nil && (resolved.Binding == nil || *resolved.Binding != *binding) {
			return Object{}, nil, ErrDenied
		}
		return resolved, body, nil
	}
	return Object{}, nil, ErrDenied
}

func (s *Service) RequestAccess(actor, id, role, message string) (AccessRequest, error) {
	return s.requestAccess(actor, "", id, role, message)
}

// The authenticated HTTP caller supplies its original product. An empty
// product is reserved for the existing direct Go caller contract.
func (s *Service) requestAccess(actor, product, id, role, message string) (AccessRequest, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return AccessRequest{}, stateCallErr
	}
	defer releaseStateCall()
	if err := s.objectWriteFence(); err != nil {
		return AccessRequest{}, err
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return AccessRequest{}, err
	}
	defer s.unlockObjectState()
	if !validAccount(actor) || (product != "" && product != "cloud" && product != "docs") || (role != "viewer" && role != "editor") || len(message) > 500 {
		return AccessRequest{}, ErrInvalid
	}
	if obj, ok := s.state.Objects[id]; !ok || (product != "" && obj.Product != product) {
		return AccessRequest{}, ErrNotFound
	}
	before, err := snapshotObjectState(s.state)
	if err != nil {
		return AccessRequest{}, err
	}
	r := AccessRequest{ID: newID("access"), ObjectID: id, Requester: actor, RequestedRole: role, Message: message, Status: "pending", CreatedAt: s.cfg.Now()}
	s.state.AccessRequests[r.ID] = r
	if err := s.persistObjectState(before, "access.request", actor, id, map[string]any{"role": role}); err != nil {
		return AccessRequest{}, err
	}
	return detachedAccessRequest(r), nil
}
func (s *Service) DecideAccess(actor, product, requestID, decision string) (AccessRequest, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return AccessRequest{}, stateCallErr
	}
	defer releaseStateCall()
	if err := s.objectWriteFence(); err != nil {
		return AccessRequest{}, err
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return AccessRequest{}, err
	}
	defer s.unlockObjectState()
	r, ok := s.state.AccessRequests[requestID]
	if !ok {
		return AccessRequest{}, ErrNotFound
	}
	if _, err := s.require(actor, r.ObjectID, 3); err != nil {
		return AccessRequest{}, err
	}
	if obj := s.state.Objects[r.ObjectID]; obj.Product != product {
		return AccessRequest{}, ErrDenied
	}
	if r.Status != "pending" || (decision != "approved" && decision != "denied") {
		return AccessRequest{}, ErrInvalid
	}
	before, err := snapshotObjectState(s.state)
	if err != nil {
		return AccessRequest{}, err
	}
	now := s.cfg.Now()
	r.Status = decision
	r.DecidedAt = &now
	r.DecidedBy = actor
	s.state.AccessRequests[r.ID] = r
	if decision == "approved" {
		g := Grant{ID: newID("grant"), ObjectID: r.ObjectID, Principal: r.Requester, Role: r.RequestedRole, CreatedBy: actor, CreatedAt: now}
		s.state.Grants[g.ID] = g
	}
	if err := s.persistObjectState(before, "access."+decision, actor, r.ObjectID, map[string]any{"requestId": r.ID}); err != nil {
		return AccessRequest{}, err
	}
	return detachedAccessRequest(r), nil
}

func (s *Service) AccessRequests(actor, id string) ([]AccessRequest, error) {
	return s.accessRequests(actor, "", id)
}

func (s *Service) accessRequests(actor, product, id string) ([]AccessRequest, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return nil, stateCallErr
	}
	defer releaseStateCall()
	s.mu.Lock()
	defer s.mu.Unlock()
	if product != "" && product != "cloud" && product != "docs" {
		return nil, ErrInvalid
	}
	if obj, ok := s.state.Objects[id]; !ok || (product != "" && obj.Product != product) {
		return nil, ErrNotFound
	}
	if _, err := s.require(actor, id, 3); err != nil {
		return nil, err
	}
	if err := s.pendingAccessRequestsReadLocked(id); err != nil {
		return nil, err
	}
	out := []AccessRequest{}
	for _, request := range s.state.AccessRequests {
		if request.ObjectID == id {
			out = append(out, detachedAccessRequest(request))
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.After(out[j].CreatedAt) })
	return out, nil
}

func (s *Service) AddComment(actor, id string, version int, body string, mentions []string) (Comment, error) {
	return s.addCommentInProduct(actor, "", id, version, body, mentions)
}

func (s *Service) addCommentInProduct(actor, product, id string, version int, body string, mentions []string) (Comment, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return Comment{}, stateCallErr
	}
	defer releaseStateCall()
	if err := s.objectWriteFence(); err != nil {
		return Comment{}, err
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return Comment{}, err
	}
	defer s.unlockObjectState()
	obj, err := s.requireInProduct(actor, product, id, 1)
	if err != nil {
		return Comment{}, err
	}
	if obj.Kind != KindDoc || version < 1 || version > obj.Version || strings.TrimSpace(body) == "" || len(body) > 2000 || len(mentions) > 20 {
		return Comment{}, ErrInvalid
	}
	for _, m := range mentions {
		if !validAccount(m) {
			return Comment{}, ErrInvalid
		}
	}
	c := Comment{ID: newID("comment"), ObjectID: id, Version: version, Author: actor, Body: strings.TrimSpace(body), Mentions: append([]string(nil), mentions...), CreatedAt: s.cfg.Now()}
	s.state.Comments[id] = append(s.state.Comments[id], c)
	if err := s.persist("comment.create", actor, id, map[string]any{"version": version, "mentions": len(mentions)}); err != nil {
		return Comment{}, err
	}
	return c, nil
}
func (s *Service) Comments(actor, id string) ([]Comment, error) {
	return s.commentsInProduct(actor, "", id)
}

func (s *Service) commentsInProduct(actor, product, id string) ([]Comment, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return nil, stateCallErr
	}
	defer releaseStateCall()
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.requireInProduct(actor, product, id, 1); err != nil {
		return nil, err
	}
	return append([]Comment(nil), s.state.Comments[id]...), nil
}
func (s *Service) Presence(actor, id, label string) ([]Presence, error) {
	return s.presenceInProduct(actor, "", id, label)
}

func (s *Service) presenceInProduct(actor, product, id, label string) ([]Presence, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return nil, stateCallErr
	}
	defer releaseStateCall()
	if err := s.objectWriteFence(); err != nil {
		return nil, err
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return nil, err
	}
	defer s.unlockObjectState()
	if _, err := s.requireInProduct(actor, product, id, 1); err != nil {
		return nil, err
	}
	now := s.cfg.Now()
	for k, p := range s.state.Presence {
		if !p.ExpiresAt.After(now) {
			delete(s.state.Presence, k)
		}
	}
	key := id + ":" + actor
	s.state.Presence[key] = Presence{ObjectID: id, Actor: actor, Label: strings.TrimSpace(label), ExpiresAt: now.Add(45 * time.Second)}
	out := []Presence{}
	for _, p := range s.state.Presence {
		if p.ObjectID == id {
			out = append(out, p)
		}
	}
	if len(out) > 25 {
		out = out[:25]
	}
	return out, nil
}

func auditProduct(event AuditEvent, objects map[string]Object) string {
	if object, ok := objects[event.ObjectID]; ok {
		return object.Product
	}
	if product, ok := event.Details["product"].(string); ok {
		return product
	}
	return ""
}

func (s *Service) Audit(actor, product string) ([]AuditEvent, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return nil, stateCallErr
	}
	defer releaseStateCall()
	if product != "cloud" && product != "docs" {
		return nil, ErrInvalid
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.pendingACLCollectionReadLocked(actor, product); err != nil {
		return nil, err
	}
	if err := s.pendingLifecycleAuditReadLocked(actor, product); err != nil {
		return nil, err
	}
	if err := s.pendingStarAuditReadLocked(actor, product); err != nil {
		return nil, err
	}
	if err := s.pendingAccessAuditReadLocked(actor, product); err != nil {
		return nil, err
	}
	if err := s.pendingEgressAuditReadLocked(actor, product); err != nil {
		return nil, err
	}
	if err := s.pendingExportAuditReadLocked(actor); err != nil {
		return nil, err
	}
	if err := s.pendingDeletionAuditLocked(actor); err != nil {
		return nil, err
	}
	if err := s.pendingPermanentDeleteAuditLocked(actor); err != nil {
		return nil, err
	}
	if err := s.pendingErasePrepareProductLocked(product); err != nil {
		return nil, err
	}
	out := []AuditEvent{}
	for i := len(s.state.Audit) - 1; i >= 0 && len(out) < 200; i-- {
		e := s.state.Audit[i]
		if auditProduct(e, s.state.Objects) != product {
			continue
		}
		if e.Actor == actor {
			out = append(out, detachedAuditEvent(e))
			continue
		}
		if e.ObjectID != "" {
			if o, ok := s.state.Objects[e.ObjectID]; ok && rank(s.role(actor, o)) >= 3 {
				out = append(out, detachedAuditEvent(e))
			}
		}
	}
	return out, nil
}
func (s *Service) usedLockedProduct(actor, product string) int64 {
	var total int64
	seen := map[string]bool{}
	for _, o := range s.state.Objects {
		if o.Owner != actor || o.Product != product || o.Kind == KindFolder {
			continue
		}
		for _, version := range s.state.Versions[o.ID] {
			if !seen[version.Hash] {
				seen[version.Hash] = true
				total += version.Size
			}
		}
	}
	return total
}

func (s *Service) usedLocked(actor string) int64 {
	var total int64
	seen := map[string]bool{}
	for _, object := range s.state.Objects {
		if object.Owner != actor || object.Kind == KindFolder {
			continue
		}
		for _, version := range s.state.Versions[object.ID] {
			key := object.Product + "\x00" + version.Hash
			if !seen[key] {
				seen[key] = true
				total += version.Size
			}
		}
	}
	return total
}

func (s *Service) additionalLocked(actor, product, hash string, size int64) int64 {
	for _, object := range s.state.Objects {
		if object.Owner != actor || object.Product != product {
			continue
		}
		for _, version := range s.state.Versions[object.ID] {
			if version.Hash == hash {
				return 0
			}
		}
	}
	return size
}

// Quota retains its legacy signature. Negative values indicate retirement or
// an unresolved snapshot outcome;
// copied Service values panic with ErrOriginalServiceIdentity. QuotaChecked
// returns identity failures as ordinary errors.
func (s *Service) Quota(actor, product string) (used, limit int64) {
	releaseStateCall, err := s.beginStateCall()
	if err != nil {
		if errors.Is(err, ErrOriginalServiceIdentity) {
			panic(err)
		}
		return -1, -1
	}
	defer releaseStateCall()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.objectWriteErr != nil {
		return -1, -1
	}
	return s.usedLockedProduct(actor, product), s.cfg.QuotaBytes
}

// QuotaChecked preserves the original Quota API while exposing the exact
// admission failure to callers that can return an error.
func (s *Service) QuotaChecked(actor, product string) (int64, int64, error) {
	releaseStateCall, err := s.beginStateCall()
	if err != nil {
		return 0, 0, err
	}
	defer releaseStateCall()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.objectWriteErr != nil {
		return 0, 0, s.objectWriteErr
	}
	return s.usedLockedProduct(actor, product), s.cfg.QuotaBytes, nil
}

func (s *Service) Usage(actor, product string) (UsageReport, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return UsageReport{}, stateCallErr
	}
	defer releaseStateCall()
	if !validAccount(actor) || (product != "cloud" && product != "docs") {
		return UsageReport{}, ErrInvalid
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.objectWriteErr != nil {
		return UsageReport{}, s.objectWriteErr
	}
	before, err := json.Marshal(s.state)
	if err != nil {
		return UsageReport{}, err
	}
	usage := s.settleStorageLocked(actor, product)
	if err := s.persistUnauditedSnapshotLocked(before, "usage.settle", actor, ""); err != nil {
		return UsageReport{}, err
	}
	return UsageReport{
		SchemaVersion:  2,
		Source:         "ynx-cloudd-local-meter",
		Authority:      "YNX control-plane observed usage; not a provider invoice",
		AsOf:           s.cfg.Now(),
		Owner:          actor,
		Product:        product,
		StorageBytes:   s.usedLockedProduct(actor, product),
		FreeQuotaBytes: s.cfg.QuotaBytes,
		Counters:       usage,
		PricingStatus:  "not-configured-no-charge",
		Coverage: map[string]string{
			"storageBytes":       "exact current deduplicated immutable-version bytes recorded by this control plane",
			"storageByteSeconds": "whole-second integral of exact current storage since storageCoverageStartsAt; pre-schema-v5 history is not estimated",
			"ingressBytes":       "accepted object-version bytes, including provider-direct completions",
			"egressBytes":        "HTTP response payload bytes whose post-delivery meter snapshot was persisted; failed meter writes may be absent",
			"scanBytes":          "accepted object-version bytes submitted to the configured scanner boundary",
			"aiInputUnits":       "provider-independent preflight estimate; not provider-billed tokens",
			"backupBytes":        "not attributable per owner in the operator recovery archive; reported as zero",
			"replicaBytes":       "no replicated provider configured; reported as zero",
			"financials":         "no pricing provider configured; all monetary fields are zero and no charge is authorized",
		},
	}, nil
}

func (s *Service) RecordEgress(actor, product, objectID string, bytes int64, channel string) error {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return stateCallErr
	}
	defer releaseStateCall()
	if err := s.objectWriteFence(); err != nil {
		return err
	}
	if !validAccount(actor) || (product != "cloud" && product != "docs") || bytes < 0 || (channel != "session" && channel != "share" && channel != "export") {
		return ErrInvalid
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return err
	}
	defer s.unlockObjectState()
	before, err := snapshotObjectState(s.state)
	if err != nil {
		return err
	}
	s.meterLocked(actor, product, 0, bytes, 0, 0, 0)
	return s.persistObjectState(before, "meter.egress", actor, objectID, map[string]any{"product": product, "bytes": bytes, "channel": channel})
}

func (s *Service) AIStatus(ctx context.Context) map[string]any {
	releaseStateCall, err := s.beginStateCall()
	if err != nil {
		return map[string]any{"available": false, "error": err.Error()}
	}
	defer releaseStateCall()
	provider, model, ok := s.cfg.AIProvider.Status(ctx)
	return map[string]any{"provider": provider, "model": model, "available": ok, "boundary": "selected file versions only; encrypted content excluded"}
}
func (s *Service) CreateAIJob(ctx context.Context, actor, product, mode, instruction string, ids []string, versions []int, consent bool) (AIJob, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return AIJob{}, stateCallErr
	}
	defer releaseStateCall()
	if err := s.objectWriteFence(); err != nil {
		return AIJob{}, err
	}
	if product != "cloud" && product != "docs" {
		return AIJob{}, ErrInvalid
	}
	if !consent || len(ids) == 0 || len(ids) > 12 || len(ids) != len(versions) || len(instruction) > 4000 {
		return AIJob{}, ErrInvalid
	}
	allowed := map[string]bool{"summarize": true, "answer": true, "draft": true, "revise": true, "organize": true}
	if !allowed[mode] {
		return AIJob{}, ErrInvalid
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return AIJob{}, err
	}
	contexts := []AIContext{}
	citations := []string{}
	for i, id := range ids {
		obj, err := s.require(actor, id, 1)
		if err != nil {
			s.unlockObjectState()
			return AIJob{}, err
		}
		if obj.Product != product {
			s.unlockObjectState()
			return AIJob{}, ErrDenied
		}
		if obj.Encryption.ClientSide {
			s.unlockObjectState()
			return AIJob{}, errors.New("client-encrypted content cannot be sent to AI")
		}
		v := versions[i]
		if v == 0 {
			v = obj.Version
		}
		var selected *Version
		for n := range s.state.Versions[id] {
			if s.state.Versions[id][n].Number == v {
				x := s.state.Versions[id][n]
				selected = &x
				break
			}
		}
		if selected == nil {
			s.unlockObjectState()
			return AIJob{}, ErrNotFound
		}
		b, err := s.cfg.ObjectStore.Get(ctx, selected.BlobPath, selected.Hash)
		if err != nil {
			s.unlockObjectState()
			return AIJob{}, err
		}
		contexts = append(contexts, AIContext{ObjectID: id, Version: v, Name: obj.Name, Content: string(b)})
		citations = append(citations, fmt.Sprintf("%s@v%d", id, v))
	}
	provider, model, available := s.cfg.AIProvider.Status(ctx)
	job := AIJob{ID: newID("ai"), Product: product, Actor: actor, Mode: mode, ObjectIDs: append([]string(nil), ids...), Versions: append([]int(nil), versions...), Instruction: instruction, Provider: provider, Model: model, Estimate: len(instruction) / 4, ConsentAt: s.cfg.Now(), Status: "queued", Citations: citations}
	for _, c := range contexts {
		job.Estimate += len(c.Content) / 4
	}
	before, err := snapshotObjectState(s.state)
	if err != nil {
		s.unlockObjectState()
		return AIJob{}, err
	}
	jobCtx, cancel, err := s.beginOwnedAI(job.ID)
	if err != nil {
		s.unlockObjectState()
		return AIJob{}, err
	}
	s.state.AIJobs[job.ID] = job
	s.meterLocked(actor, product, 0, 0, 0, int64(job.Estimate), 1)
	if err = s.persistObjectState(before, "ai.consent", actor, "", map[string]any{"product": product, "jobId": job.ID, "mode": mode, "contexts": citations, "estimatedUnits": job.Estimate}); err != nil {
		cancel()
		s.finishOwnedAI(job.ID)
		s.unlockObjectState()
		return AIJob{}, err
	}
	s.cancels[job.ID] = cancel
	s.unlockObjectState()
	go s.runAIJob(jobCtx, job, instruction, contexts, available)
	return job, nil
}

func (s *Service) runAIJob(ctx context.Context, job AIJob, instruction string, contexts []AIContext, available bool) {
	defer s.finishOwnedAI(job.ID)
	if err := s.objectWriteFence(); err != nil {
		return
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return
	}
	if existing := s.state.AIJobs[job.ID]; existing.Status == "canceled" {
		s.unlockObjectState()
		return
	}
	job.Status = "running"
	s.state.AIJobs[job.ID] = job
	_ = s.persist("ai.started", job.Actor, "", map[string]any{"product": job.Product, "jobId": job.ID})
	s.unlockObjectState()
	if !available {
		job.Status = "failed"
		job.Error = "YNX AI Gateway provider is unavailable"
	} else {
		result, err := s.cfg.AIProvider.Complete(ctx, instruction, contexts)
		if errors.Is(err, context.Canceled) || ctx.Err() != nil {
			job.Status = "canceled"
			job.Error = "canceled by user"
		} else if err != nil {
			job.Status = "failed"
			job.Error = err.Error()
		} else {
			job.Status = "review"
			job.Result = result
		}
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return
	}
	delete(s.cancels, job.ID)
	if current := s.state.AIJobs[job.ID]; current.Status == "canceled" {
		job.Status = "canceled"
		job.Error = "canceled by user"
	}
	s.state.AIJobs[job.ID] = job
	_ = s.persist("ai.result", job.Actor, "", map[string]any{"product": job.Product, "jobId": job.ID, "status": job.Status})
	s.unlockObjectState()
}

func (s *Service) GetAIJob(actor, product, id string) (AIJob, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return AIJob{}, stateCallErr
	}
	defer releaseStateCall()
	s.mu.Lock()
	defer s.mu.Unlock()
	job, ok := s.state.AIJobs[id]
	if !ok {
		return AIJob{}, ErrNotFound
	}
	if job.Actor != actor || job.Product != product {
		return AIJob{}, ErrDenied
	}
	return job, nil
}

func (s *Service) CancelAIJob(actor, product, id string) (AIJob, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return AIJob{}, stateCallErr
	}
	defer releaseStateCall()
	if err := s.objectWriteFence(); err != nil {
		return AIJob{}, err
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return AIJob{}, err
	}
	job, ok := s.state.AIJobs[id]
	if !ok {
		s.unlockObjectState()
		return AIJob{}, ErrNotFound
	}
	if job.Actor != actor || job.Product != product || (job.Status != "queued" && job.Status != "running") {
		s.unlockObjectState()
		return AIJob{}, ErrDenied
	}
	job.Status = "canceled"
	job.Error = "canceled by user"
	s.state.AIJobs[id] = job
	cancel := s.cancels[id]
	_ = s.persist("ai.canceled", actor, "", map[string]any{"product": product, "jobId": id})
	s.unlockObjectState()
	if cancel != nil {
		cancel()
	}
	return job, nil
}
func (s *Service) ReviewAI(actor, product, id, decision string) (AIJob, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return AIJob{}, stateCallErr
	}
	defer releaseStateCall()
	if err := s.objectWriteFence(); err != nil {
		return AIJob{}, err
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return AIJob{}, err
	}
	defer s.unlockObjectState()
	j, ok := s.state.AIJobs[id]
	if !ok {
		return AIJob{}, ErrNotFound
	}
	if j.Actor != actor || j.Product != product || j.Status != "review" || (decision != "applied" && decision != "rejected") {
		return AIJob{}, ErrDenied
	}
	now := s.cfg.Now()
	j.Status = decision
	if decision == "applied" {
		j.AppliedAt = &now
	} else {
		j.RejectedAt = &now
	}
	s.state.AIJobs[id] = j
	if err := s.persist("ai."+decision, actor, "", map[string]any{"product": product, "jobId": id}); err != nil {
		return AIJob{}, err
	}
	return j, nil
}

func walletProductBinding(request WalletAuthorizationRequest) (string, error) {
	type binding struct {
		product, client, bundle, callback string
		scopes                            []string
	}
	bindings := []binding{
		{"cloud", "ynx-cloud-mobile-v1", "com.ynxweb4.cloud", "ynxcloud://wallet-auth/callback", []string{"ai.use", "audit.read", "data.delete", "files.read", "files.write", "permissions.manage"}},
		{"docs", "ynx-docs-mobile-v1", "com.ynxweb4.docs", "ynxdocs://wallet-auth/callback", []string{"ai.use", "audit.read", "comments.write", "data.delete", "documents.read", "documents.write", "sharing.manage"}},
		{"cloud", "ynx-cloud-web-v1", "web.ynx.cloud", "https://web4.ynxweb4.com/cloud/auth/callback", []string{"ai.use", "audit.read", "data.delete", "files.read", "files.write", "permissions.manage"}},
		{"docs", "ynx-docs-web-v1", "web.ynx.docs", "https://docs.staging.ynx.network/auth/callback", []string{"ai.use", "audit.read", "comments.write", "data.delete", "documents.read", "documents.write", "sharing.manage"}},
	}
	for _, b := range bindings {
		if request.RequestingProduct != b.product || request.ProductClientID != b.client || request.BundleID != b.bundle || request.Callback != b.callback || len(request.Scopes) == 0 || len(request.Scopes) > len(b.scopes) {
			continue
		}
		allowed, previous := map[string]bool{}, ""
		for _, scope := range b.scopes {
			allowed[scope] = true
		}
		valid := true
		for _, scope := range request.Scopes {
			if !allowed[scope] || scope <= previous {
				valid = false
				break
			}
			previous = scope
		}
		if valid {
			return b.product, nil
		}
	}
	return "", ErrInvalid
}

func authorizationDigest(request WalletAuthorizationRequest) (string, error) {
	b, err := json.Marshal(request)
	if err != nil {
		return "", err
	}
	var value map[string]any
	if err := json.Unmarshal(b, &value); err != nil {
		return "", err
	}
	canonical, err := json.Marshal(value)
	if err != nil {
		return "", err
	}
	return hashBytes(canonical), nil
}

func validateWalletPair(request WalletAuthorizationRequest, approval WalletApproval, now time.Time) (string, time.Time, error) {
	product, err := walletProductBinding(request)
	if err != nil || request.Version != "1" || request.ChainID != ChainID || request.ProductDeviceAlgorithm != "p256-sha256" || len(request.Nonce) < 32 || len(request.Nonce) > 64 || len(request.ProductDeviceKey) != 44 || len(request.Purpose) < 8 || len(request.Purpose) > 280 {
		return "", time.Time{}, ErrInvalid
	}
	issued, err1 := time.Parse(time.RFC3339Nano, request.IssuedAt)
	expires, err2 := time.Parse(time.RFC3339Nano, request.ExpiresAt)
	if err1 != nil || err2 != nil || issued.After(now.Add(30*time.Second)) || !expires.After(now) || expires.Sub(issued) > 5*time.Minute || !expires.After(issued) {
		return "", time.Time{}, ErrInvalid
	}
	digest, err := authorizationDigest(request)
	if err != nil {
		return "", time.Time{}, ErrInvalid
	}
	approvalIssued, approvalErr := time.Parse(time.RFC3339Nano, approval.IssuedAt)
	if approvalErr != nil || approval.Version != "1" || approval.RequestDigest != digest || approval.Nonce != request.Nonce || approval.ChainID != request.ChainID || approval.RequestingProduct != request.RequestingProduct || approval.ProductClientID != request.ProductClientID || approval.BundleID != request.BundleID || approval.ProductDeviceAlgorithm != request.ProductDeviceAlgorithm || approval.ProductDeviceKey != request.ProductDeviceKey || approval.Callback != request.Callback || approval.Purpose != request.Purpose || approval.ExpiresAt != request.ExpiresAt || strings.Join(approval.GrantedScopes, "\n") != strings.Join(request.Scopes, "\n") || !validAccount(approval.Account) || len(approval.AccountPublicKey) != 66 || len(approval.WalletSignature) != 128 || approvalIssued.Before(issued) || approvalIssued.After(now.Add(30*time.Second)) {
		return "", time.Time{}, ErrInvalid
	}
	return product, expires, nil
}

func (s *Service) CreateWalletChallenge(request WalletAuthorizationRequest, approval WalletApproval) (GatewayChallenge, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return GatewayChallenge{}, stateCallErr
	}
	defer releaseStateCall()
	if err := s.objectWriteFence(); err != nil {
		return GatewayChallenge{}, err
	}
	now := s.cfg.Now().UTC().Truncate(time.Millisecond)
	product, approvalExpiry, err := validateWalletPair(request, approval, now)
	if err != nil {
		return GatewayChallenge{}, err
	}
	expires := now.Add(3 * time.Minute)
	if approvalExpiry.Before(expires) {
		expires = approvalExpiry
	}
	challenge := GatewayChallenge{Version: "1", Challenge: newID("gateway"), RequestDigest: approval.RequestDigest, ProductClientID: approval.ProductClientID, BundleID: approval.BundleID, ProductDeviceAlgorithm: approval.ProductDeviceAlgorithm, ProductDeviceKey: approval.ProductDeviceKey, Account: approval.Account, Scopes: append([]string(nil), approval.GrantedScopes...), IssuedAt: now.Format("2006-01-02T15:04:05.000Z"), ExpiresAt: expires.Format("2006-01-02T15:04:05.000Z")}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return GatewayChallenge{}, err
	}
	defer s.unlockObjectState()
	for id, pending := range s.state.WalletChallenges {
		if !pending.CreatedAt.Add(5 * time.Minute).After(now) {
			delete(s.state.WalletChallenges, id)
		}
	}
	s.state.WalletChallenges[challenge.Challenge] = PendingWalletChallenge{Challenge: challenge, Product: product, Callback: request.Callback, Nonce: request.Nonce, CreatedAt: now}
	if err := s.persist("session.challenge", approval.Account, "", map[string]any{"product": product, "requestDigest": approval.RequestDigest}); err != nil {
		return GatewayChallenge{}, err
	}
	return challenge, nil
}

func (s *Service) CreateSession(ctx context.Context, envelope WalletSessionEnvelope) (string, Session, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return "", Session{}, stateCallErr
	}
	defer releaseStateCall()
	if ctx == nil {
		return "", Session{}, ErrInvalid
	}
	if err := ctx.Err(); err != nil {
		return "", Session{}, err
	}
	// Own the public selection across the asynchronous original verifier.
	envelope.AuthorizationRequest.Scopes = append([]string(nil), envelope.AuthorizationRequest.Scopes...)
	envelope.WalletApproval.GrantedScopes = append([]string(nil), envelope.WalletApproval.GrantedScopes...)
	envelope.GatewayCompletion.Challenge.Scopes = append([]string(nil), envelope.GatewayCompletion.Challenge.Scopes...)
	if err := s.objectWriteFence(); err != nil {
		return "", Session{}, err
	}
	now := s.cfg.Now().UTC()
	product, expires, err := validateWalletPair(envelope.AuthorizationRequest, envelope.WalletApproval, now)
	if err != nil {
		return "", Session{}, err
	}
	challenge := envelope.GatewayCompletion.Challenge
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return "", Session{}, err
	}
	pending, ok := s.state.WalletChallenges[challenge.Challenge]
	s.unlockObjectState()
	if !ok || pending.Product != product || pending.Callback != envelope.AuthorizationRequest.Callback || pending.Nonce != envelope.AuthorizationRequest.Nonce || !reflect.DeepEqual(pending.Challenge, challenge) {
		return "", Session{}, errors.New("canonical Wallet challenge mismatch or replay")
	}
	pending.Challenge.Scopes = append([]string(nil), pending.Challenge.Scopes...)
	challengeExpiry, err := time.Parse(time.RFC3339Nano, challenge.ExpiresAt)
	if err != nil || !challengeExpiry.After(now) || len(envelope.GatewayCompletion.DeviceSignature) < 90 {
		return "", Session{}, ErrInvalid
	}
	claims, err := s.cfg.WalletVerifier.Verify(ctx, envelope)
	if err != nil {
		return "", Session{}, err
	}
	issuedAt, err := time.Parse(time.RFC3339Nano, claims.IssuedAt)
	if err != nil || claims.ExpiresAt != envelope.WalletApproval.ExpiresAt {
		return "", Session{}, ErrInvalid
	}
	token := newID("session")
	session := Session{TokenHash: hashBytes([]byte(token)), SessionBinding: claims.SessionBinding, RequestDigest: claims.RequestDigest, Account: claims.Account, Product: product, ClientID: claims.ProductClientID, BundleID: claims.BundleID, Callback: envelope.AuthorizationRequest.Callback, DeviceKey: envelope.AuthorizationRequest.ProductDeviceKey, Scopes: append([]string(nil), claims.Scopes...), IssuedAt: issuedAt, ExpiresAt: expires}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return "", Session{}, err
	}
	defer s.unlockObjectState()
	// Verification can complete after cancellation, expiry, clock regression or
	// another completion. Recheck under the SAME original commit lock before
	// consuming its challenge/nonce or publishing a session. No new verifier.
	if err := ctx.Err(); err != nil {
		return "", Session{}, err
	}
	completedAt := s.cfg.Now().UTC()
	currentProduct, currentExpiry, currentErr := validateWalletPair(envelope.AuthorizationRequest, envelope.WalletApproval, completedAt)
	if currentErr != nil || currentProduct != product || !currentExpiry.Equal(expires) || completedAt.Before(now) || !challengeExpiry.After(completedAt) || !expires.After(completedAt) || issuedAt.After(completedAt.Add(30*time.Second)) {
		return "", Session{}, ErrInvalid
	}
	currentPending, pendingExists := s.state.WalletChallenges[challenge.Challenge]
	if !pendingExists || !reflect.DeepEqual(currentPending, pending) {
		return "", Session{}, ErrInvalid
	}
	for nonce, expiry := range s.state.Nonces {
		if !expiry.After(completedAt) {
			delete(s.state.Nonces, nonce)
		}
	}
	nonceKey := product + ":" + envelope.AuthorizationRequest.ProductClientID + ":" + envelope.AuthorizationRequest.Nonce
	if _, replayed := s.state.Nonces[nonceKey]; replayed {
		return "", Session{}, errors.New("Wallet assertion nonce replay rejected")
	}
	if _, exists := s.state.WalletChallenges[challenge.Challenge]; !exists {
		return "", Session{}, errors.New("canonical Wallet challenge replay rejected")
	}
	delete(s.state.WalletChallenges, challenge.Challenge)
	s.state.Nonces[nonceKey] = expires
	s.state.Sessions[session.TokenHash] = session
	if err := s.persist("session.create", claims.Account, "", map[string]any{"product": product, "clientId": claims.ProductClientID, "requestDigest": claims.RequestDigest, "sessionBinding": claims.SessionBinding, "scopes": claims.Scopes}); err != nil {
		return "", Session{}, err
	}
	return token, session, nil
}
func (s *Service) Authenticate(token string) (Session, error) {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return Session{}, stateCallErr
	}
	defer releaseStateCall()
	s.mu.Lock()
	defer s.mu.Unlock()
	session, ok := s.state.Sessions[hashBytes([]byte(token))]
	if err := s.pendingErasePrepareSessionLocked(session, ok); err != nil {
		return Session{}, err
	}
	if !ok || !session.ExpiresAt.After(s.cfg.Now()) {
		return Session{}, ErrDenied
	}
	return session, nil
}
func (s *Service) RevokeSession(token string) error {
	releaseStateCall, stateCallErr := s.beginStateCall()
	if stateCallErr != nil {
		return stateCallErr
	}
	defer releaseStateCall()
	if err := s.objectWriteFence(); err != nil {
		return err
	}
	s.mu.Lock()
	if err := s.objectWriteErr; err != nil {
		s.mu.Unlock()
		return err
	}
	defer s.unlockObjectState()
	h := hashBytes([]byte(token))
	session, ok := s.state.Sessions[h]
	if !ok {
		return ErrNotFound
	}
	before, err := snapshotObjectState(s.state)
	if err != nil {
		return err
	}
	delete(s.state.Sessions, h)
	return s.persistObjectState(before, "session.revoke", session.Account, "", map[string]any{"product": session.Product})
}

func (s *Service) Health() map[string]any {
	releaseStateCall, err := s.beginStateCall()
	if err != nil {
		return map[string]any{"ok": false, "error": err.Error()}
	}
	defer releaseStateCall()
	s.mu.Lock()
	defer s.mu.Unlock()
	version := strings.TrimSpace(s.cfg.ReleaseVersion)
	if version == "" {
		version = "1.0.0"
	}
	_, direct := s.cfg.ObjectStore.(DirectUploadStore)
	return map[string]any{"ok": true, "service": "ynx-cloudd", "version": version, "commit": strings.TrimSpace(s.cfg.ReleaseCommit), "mode": s.serviceMode(), "schemaVersion": s.state.SchemaVersion, "objects": len(s.state.Objects), "activeMultipartUploads": len(s.state.MultipartUploads), "directUploads": len(s.state.DirectUploads), "presignedDirectUploadAvailable": direct, "chainId": ChainID, "evmChainId": EVMChainID, "nativeSymbol": NativeSymbol, "durability": s.cfg.ObjectStore.Boundary(), "trustBoundary": s.cfg.TrustSink.Boundary(), "maxUploadBytes": MaxUploadBytes, "maxMultipartBytes": MaxMultipartBytes, "maxMultipartParts": MaxMultipartParts, "maxDirectUploadBytes": MaxDirectUploadBytes, "multipartBoundary": "resumable bounded assembly; not provider-native streaming multipart", "quotaBytes": s.cfg.QuotaBytes}
}

func (s *Service) Readiness() (bool, map[string]bool) {
	releaseStateCall, err := s.beginStateCall()
	if err != nil {
		if errors.Is(err, ErrOriginalServiceIdentity) {
			return false, map[string]bool{"serviceIdentity": false}
		}
		return false, map[string]bool{"serviceActive": false}
	}
	defer releaseStateCall()
	s.mu.Lock()
	defer s.mu.Unlock()
	want, err := stateIntegrity(s.state)
	stateOK := err == nil && want == s.state.IntegrityHash
	_, walletUnavailable := s.cfg.WalletVerifier.(UnavailableWalletVerifier)
	checks := map[string]bool{
		"stateIntegrity":      stateOK,
		"walletVerifierBound": !walletUnavailable,
		"objectStoreBound":    s.cfg.ObjectStore != nil,
		"scannerBound":        s.cfg.Scanner != nil,
	}
	return stateOK && !walletUnavailable && s.cfg.ObjectStore != nil && s.cfg.Scanner != nil, checks
}

func (s *Service) serviceMode() string {
	if s.cfg.ExitMode {
		return "user-exit"
	}
	return "normal"
}

func (s *Service) Liveness() map[string]any {
	releaseStateCall, err := s.beginStateCall()
	if err != nil {
		return map[string]any{"ok": false, "error": err.Error()}
	}
	defer releaseStateCall()
	version := strings.TrimSpace(s.cfg.ReleaseVersion)
	if version == "" {
		version = "1.0.0"
	}
	return map[string]any{"ok": true, "service": "ynx-cloudd", "version": version, "commit": strings.TrimSpace(s.cfg.ReleaseCommit), "mode": s.serviceMode(), "source": "YNX Cloud process liveness", "asOf": s.cfg.Now()}
}
