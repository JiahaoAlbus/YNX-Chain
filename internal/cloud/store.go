package cloud

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const CurrentStateSchemaVersion = 9

func newState() persistentState {
	return persistentState{SchemaVersion: CurrentStateSchemaVersion, Objects: map[string]Object{}, Versions: map[string][]Version{}, Grants: map[string]Grant{}, Links: map[string]ShareLink{}, AccessRequests: map[string]AccessRequest{}, Comments: map[string][]Comment{}, Presence: map[string]Presence{}, AIJobs: map[string]AIJob{}, Sessions: map[string]Session{}, WalletChallenges: map[string]PendingWalletChallenge{}, Nonces: map[string]time.Time{}, Audit: []AuditEvent{}, MultipartUploads: map[string]MultipartUpload{}, BlobDeletions: map[string]BlobDeletion{}, DirectUploads: map[string]DirectUpload{}, StorageTransitions: map[string]StorageTransition{}, Usage: map[string]UsageCounters{}, DataErasures: map[string]DataErasureReceipt{}}
}

func loadState(path string) (persistentState, error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return newState(), nil
	}
	if err != nil {
		return persistentState{}, fmt.Errorf("read cloud state: %w", err)
	}
	var state persistentState
	if err := json.Unmarshal(b, &state); err != nil {
		return persistentState{}, fmt.Errorf("decode cloud state: %w", err)
	}
	if (state.SchemaVersion < 1 || state.SchemaVersion > CurrentStateSchemaVersion) || state.IntegrityHash == "" {
		return persistentState{}, errors.New("cloud state schema or integrity hash is invalid")
	}
	if !verifyStoredState(b, state) {
		return persistentState{}, errors.New("cloud state integrity verification failed")
	}
	if state.SchemaVersion < CurrentStateSchemaVersion {
		// Never rewrite a snapshot while its original commit journal is pending.
		// The older owner must reconcile that exact commit before migration.
		journal, journalErr := openObjectIntent(path+".object-commit", false)
		if journalErr == nil {
			intent, readErr := readObjectIntent(journal)
			closeErr := journal.Close()
			if readErr != nil || closeErr != nil {
				return persistentState{}, errors.Join(errObjectCommitUnknown, readErr, closeErr)
			}
			if intent.State != "clear" {
				return persistentState{}, errObjectCommitUnknown
			}
		} else if !errors.Is(journalErr, os.ErrNotExist) {
			return persistentState{}, errors.Join(errObjectCommitUnknown, journalErr)
		}
		from := state.SchemaVersion
		if err := writeMigrationBackup(path, b, from); err != nil {
			return persistentState{}, fmt.Errorf("backup v%d state before migration: %w", from, err)
		}
		normalize(&state)
		migrateObjectProducts(&state)
		state.SchemaVersion = CurrentStateSchemaVersion
		if err := validateLifecycleState(state); err != nil {
			return persistentState{}, fmt.Errorf("validate migrated storage lifecycle state: %w", err)
		}
		if err := saveState(path, &state); err != nil {
			return persistentState{}, fmt.Errorf("persist v%d to v%d migration: %w", from, CurrentStateSchemaVersion, err)
		}
	} else {
		normalize(&state)
		if err := validateLifecycleState(state); err != nil {
			return persistentState{}, fmt.Errorf("validate storage lifecycle state: %w", err)
		}
	}
	return state, nil
}

func writeMigrationBackup(path string, b []byte, version int) error {
	backup := fmt.Sprintf("%s.v%d.bak", path, version)
	f, err := os.OpenFile(backup, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if errors.Is(err, os.ErrExist) {
		existing, readErr := os.ReadFile(backup)
		if readErr != nil {
			return readErr
		}
		var state persistentState
		if json.Unmarshal(existing, &state) != nil || state.SchemaVersion != version {
			return errors.New("existing migration backup is invalid")
		}
		if !verifyStoredState(existing, state) {
			return errors.New("existing migration backup integrity failed")
		}
		if !bytes.Equal(existing, b) {
			return errors.New("existing migration backup does not match migration source")
		}
		return nil
	}
	if err != nil {
		return err
	}
	if _, err = f.Write(b); err != nil {
		f.Close()
		os.Remove(backup)
		return err
	}
	if err = f.Sync(); err != nil {
		f.Close()
		os.Remove(backup)
		return err
	}
	return f.Close()
}

func migrateObjectProducts(state *persistentState) {
	for id, obj := range state.Objects {
		if obj.Product == "" {
			if obj.Kind == KindDoc {
				obj.Product = "docs"
			} else {
				obj.Product = "cloud"
			}
			state.Objects[id] = obj
		}
	}
	for id, u := range state.MultipartUploads {
		if u.Product == "" {
			u.Product = "cloud"
			state.MultipartUploads[id] = u
		}
	}
	for id, u := range state.DirectUploads {
		if u.Product == "" {
			u.Product = "cloud"
			state.DirectUploads[id] = u
		}
	}
	for id, job := range state.AIJobs {
		if job.Product != "" {
			continue
		}
		product := ""
		valid := len(job.ObjectIDs) > 0
		for _, objectID := range job.ObjectIDs {
			obj, ok := state.Objects[objectID]
			if !ok || obj.Product == "" || (product != "" && product != obj.Product) {
				valid = false
				break
			}
			product = obj.Product
		}
		if valid {
			job.Product = product
		} else {
			job.Status = "failed"
			job.Error = "legacy AI job lacked a single product boundary; fresh consent is required"
		}
		state.AIJobs[id] = job
	}
}

func rollbackStateToV1Legacy(source, destination string) error {
	if strings.TrimSpace(source) == "" || strings.TrimSpace(destination) == "" || source == destination {
		return errors.New("distinct source and destination are required")
	}
	journal, journalErr := openObjectIntent(source+".object-commit", false)
	if journalErr == nil {
		intent, readErr := readObjectIntent(journal)
		closeErr := journal.Close()
		if readErr != nil || closeErr != nil || intent.State != "clear" {
			return errors.Join(errObjectCommitUnknown, readErr, closeErr)
		}
	} else if !errors.Is(journalErr, os.ErrNotExist) {
		return errors.Join(errObjectCommitUnknown, journalErr)
	}
	if _, err := os.Stat(destination); !errors.Is(err, os.ErrNotExist) {
		if err == nil {
			return errors.New("rollback destination already exists")
		}
		return err
	}
	b, err := os.ReadFile(source)
	if err != nil {
		return err
	}
	var state persistentState
	if err = json.Unmarshal(b, &state); err != nil {
		return err
	}
	if state.SchemaVersion != CurrentStateSchemaVersion {
		return errors.New("rollback source is not current schema")
	}
	want, err := stateIntegrity(state)
	if err != nil || want != state.IntegrityHash {
		return errors.New("rollback source integrity verification failed")
	}
	normalize(&state)
	return writeLegacyState(destination, 1, state)
}

type objectStateV2 struct {
	ID         string     `json:"id"`
	Owner      string     `json:"owner"`
	ParentID   string     `json:"parentId,omitempty"`
	Kind       ObjectKind `json:"kind"`
	Name       string     `json:"name"`
	MIME       string     `json:"mime,omitempty"`
	Size       int64      `json:"size"`
	Hash       string     `json:"hash,omitempty"`
	Version    int        `json:"version"`
	Starred    bool       `json:"starred"`
	TrashedAt  *time.Time `json:"trashedAt,omitempty"`
	CreatedAt  time.Time  `json:"createdAt"`
	UpdatedAt  time.Time  `json:"updatedAt"`
	Encryption Encryption `json:"encryption"`
	ScanStatus string     `json:"scanStatus,omitempty"`
	Artifact   *Artifact  `json:"artifact,omitempty"`
}
type multipartStateV2 struct {
	ID           string                `json:"id"`
	Owner        string                `json:"owner"`
	ParentID     string                `json:"parentId,omitempty"`
	Name         string                `json:"name"`
	MIME         string                `json:"mime"`
	Encryption   Encryption            `json:"encryption"`
	Artifact     *Artifact             `json:"artifact,omitempty"`
	ExpectedSize int64                 `json:"expectedSize"`
	ExpectedHash string                `json:"expectedHash"`
	Status       string                `json:"status"`
	Parts        map[int]MultipartPart `json:"parts"`
	CreatedAt    time.Time             `json:"createdAt"`
	UpdatedAt    time.Time             `json:"updatedAt"`
}
type directStateV2 struct {
	ID           string     `json:"id"`
	Owner        string     `json:"owner"`
	ParentID     string     `json:"parentId,omitempty"`
	Name         string     `json:"name"`
	MIME         string     `json:"mime"`
	Encryption   Encryption `json:"encryption"`
	Artifact     *Artifact  `json:"artifact,omitempty"`
	ExpectedSize int64      `json:"expectedSize"`
	ExpectedHash string     `json:"expectedHash"`
	ProviderRef  string     `json:"providerRef,omitempty"`
	Status       string     `json:"status"`
	CreatedAt    time.Time  `json:"createdAt"`
	UpdatedAt    time.Time  `json:"updatedAt"`
	ExpiresAt    time.Time  `json:"expiresAt"`
}
type aiJobStateV2 struct {
	ID          string     `json:"id"`
	Actor       string     `json:"actor"`
	Mode        string     `json:"mode"`
	ObjectIDs   []string   `json:"objectIds"`
	Versions    []int      `json:"versions"`
	Instruction string     `json:"instruction"`
	Provider    string     `json:"provider"`
	Model       string     `json:"model"`
	Estimate    int        `json:"estimatedUnits"`
	ConsentAt   time.Time  `json:"consentAt"`
	Status      string     `json:"status"`
	Result      string     `json:"result,omitempty"`
	Citations   []string   `json:"citations,omitempty"`
	Error       string     `json:"error,omitempty"`
	AppliedAt   *time.Time `json:"appliedAt,omitempty"`
	RejectedAt  *time.Time `json:"rejectedAt,omitempty"`
}
type blobDeletionStateV2 struct {
	ID          string    `json:"id"`
	Owner       string    `json:"owner"`
	Hash        string    `json:"hash"`
	Ref         string    `json:"ref,omitempty"`
	Status      string    `json:"status"`
	Attempts    int       `json:"attempts"`
	RequestedAt time.Time `json:"requestedAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
	LastError   string    `json:"lastError,omitempty"`
}
type persistentStateV2 struct {
	SchemaVersion    int                               `json:"schemaVersion"`
	Objects          map[string]objectStateV2          `json:"objects"`
	Versions         map[string][]Version              `json:"versions"`
	Grants           map[string]Grant                  `json:"grants"`
	Links            map[string]ShareLink              `json:"links"`
	AccessRequests   map[string]AccessRequest          `json:"accessRequests"`
	Comments         map[string][]Comment              `json:"comments"`
	Presence         map[string]Presence               `json:"presence"`
	AIJobs           map[string]aiJobStateV2           `json:"aiJobs"`
	Sessions         map[string]Session                `json:"sessions"`
	WalletChallenges map[string]PendingWalletChallenge `json:"walletChallenges"`
	Nonces           map[string]time.Time              `json:"nonces"`
	Audit            []AuditEvent                      `json:"audit"`
	MultipartUploads map[string]multipartStateV2       `json:"multipartUploads"`
	BlobDeletions    map[string]blobDeletionStateV2    `json:"blobDeletions"`
	DirectUploads    map[string]directStateV2          `json:"directUploads"`
	IntegrityHash    string                            `json:"integrityHash"`
}

func marshalLegacyState(target int, state persistentState) ([]byte, error) {
	for key := range state.ObjectOperations {
		if strings.HasPrefix(key, "multipart:") {
			return nil, errors.New("legacy schema cannot retain multipart completion binding")
		}
	}
	if len(state.ObjectOperations) != 0 {
		return nil, errors.New("legacy schema cannot retain original object operations")
	}
	if len(state.LinkTokenHashes) != 0 {
		return nil, errors.New("legacy schema cannot retain share capability bindings")
	}
	for _, object := range state.Objects {
		var legacyRevision uint64
		if object.Version > 0 {
			legacyRevision = uint64(object.Version)
		}
		if objectRevision(object) != legacyRevision {
			return nil, errors.New("legacy schema cannot retain object revision")
		}
	}
	if len(state.StorageTransitions) != 0 {
		return nil, errors.New("legacy schema cannot retain storage transition evidence")
	}
	if len(state.DataErasures) != 0 {
		return nil, errors.New("legacy schema cannot retain data erasure receipts")
	}
	if len(state.DirectOperations) != 0 {
		return nil, errors.New("legacy schema cannot retain direct initiation identities")
	}
	for _, upload := range state.MultipartUploads {
		if upload.Status == "completing" {
			return nil, errors.New("legacy schema cannot retain unknown multipart completion")
		}
	}
	for _, upload := range state.MultipartUploads {
		for _, part := range upload.Parts {
			if part.OriginalRequestID != "" {
				return nil, errors.New("legacy schema cannot retain original multipart part binding")
			}
		}
	}
	for _, upload := range state.DirectUploads {
		if upload.ObjectID != "" {
			return nil, errors.New("legacy schema cannot retain direct upload object binding")
		}
		if upload.Status == "verifying" || upload.Status == "cancel-pending-provider-delete" {
			return nil, errors.New("legacy schema cannot retain unknown direct upload provider operation")
		}
		if upload.Status == "canceled" {
			return nil, errors.New("legacy schema cannot safely retain canceled direct upload")
		}
	}
	if len(state.Usage) != 0 {
		return nil, errors.New("legacy schema cannot retain usage history")
	}
	for _, deletion := range state.BlobDeletions {
		if deletion.OriginalObjectID != "" {
			return nil, errors.New("legacy schema cannot retain original deletion object binding")
		}
		if deletion.Status == "provider-unknown" {
			return nil, errors.New("legacy writer cannot preserve unknown provider deletion without replay")
		}
	}
	legacy := persistentStateV2{SchemaVersion: target, Objects: map[string]objectStateV2{}, Versions: state.Versions, Grants: state.Grants, Links: state.Links, AccessRequests: state.AccessRequests, Comments: state.Comments, Presence: state.Presence, AIJobs: map[string]aiJobStateV2{}, Sessions: state.Sessions, WalletChallenges: state.WalletChallenges, Nonces: state.Nonces, Audit: state.Audit, MultipartUploads: map[string]multipartStateV2{}, BlobDeletions: map[string]blobDeletionStateV2{}, DirectUploads: map[string]directStateV2{}}
	for id, o := range state.Objects {
		legacy.Objects[id] = objectStateV2{ID: o.ID, Owner: o.Owner, ParentID: o.ParentID, Kind: o.Kind, Name: o.Name, MIME: o.MIME, Size: o.Size, Hash: o.Hash, Version: o.Version, Starred: o.Starred, TrashedAt: o.TrashedAt, CreatedAt: o.CreatedAt, UpdatedAt: o.UpdatedAt, Encryption: o.Encryption, ScanStatus: o.ScanStatus, Artifact: o.Artifact}
	}
	for id, u := range state.MultipartUploads {
		legacy.MultipartUploads[id] = multipartStateV2{ID: u.ID, Owner: u.Owner, ParentID: u.ParentID, Name: u.Name, MIME: u.MIME, Encryption: u.Encryption, Artifact: u.Artifact, ExpectedSize: u.ExpectedSize, ExpectedHash: u.ExpectedHash, Status: u.Status, Parts: u.Parts, CreatedAt: u.CreatedAt, UpdatedAt: u.UpdatedAt}
	}
	for id, u := range state.DirectUploads {
		legacy.DirectUploads[id] = directStateV2{ID: u.ID, Owner: u.Owner, ParentID: u.ParentID, Name: u.Name, MIME: u.MIME, Encryption: u.Encryption, Artifact: u.Artifact, ExpectedSize: u.ExpectedSize, ExpectedHash: u.ExpectedHash, ProviderRef: u.ProviderRef, Status: u.Status, CreatedAt: u.CreatedAt, UpdatedAt: u.UpdatedAt, ExpiresAt: u.ExpiresAt}
	}
	for id, job := range state.AIJobs {
		legacy.AIJobs[id] = aiJobStateV2{ID: job.ID, Actor: job.Actor, Mode: job.Mode, ObjectIDs: job.ObjectIDs, Versions: job.Versions, Instruction: job.Instruction, Provider: job.Provider, Model: job.Model, Estimate: job.Estimate, ConsentAt: job.ConsentAt, Status: job.Status, Result: job.Result, Citations: job.Citations, Error: job.Error, AppliedAt: job.AppliedAt, RejectedAt: job.RejectedAt}
	}
	for id, deletion := range state.BlobDeletions {
		legacy.BlobDeletions[id] = blobDeletionStateV2{ID: deletion.ID, Owner: deletion.Owner, Hash: deletion.Hash, Ref: deletion.Ref, Status: deletion.Status, Attempts: deletion.Attempts, RequestedAt: deletion.RequestedAt, UpdatedAt: deletion.UpdatedAt, LastError: deletion.LastError}
	}
	compact, err := json.Marshal(legacy)
	if err != nil {
		return nil, err
	}
	sum := sha256.Sum256(compact)
	legacy.IntegrityHash = hex.EncodeToString(sum[:])
	return json.MarshalIndent(legacy, "", "  ")
}

func writeLegacyState(destination string, target int, state persistentState) error {
	body, err := marshalLegacyState(target, state)
	if err != nil {
		return err
	}
	f, err := os.OpenFile(destination, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err = f.Write(body); err != nil {
		f.Close()
		os.Remove(destination)
		return err
	}
	if err = f.Sync(); err != nil {
		f.Close()
		os.Remove(destination)
		return err
	}
	return f.Close()
}

func verifyStoredState(raw []byte, state persistentState) bool {
	want, err := stateIntegrity(state)
	if err == nil && want == state.IntegrityHash {
		return true
	}
	key := []byte(`"integrityHash"`)
	at := bytes.LastIndex(raw, key)
	if at < 0 {
		return false
	}
	colon := bytes.IndexByte(raw[at+len(key):], ':')
	if colon < 0 {
		return false
	}
	start := at + len(key) + colon + 1
	for start < len(raw) && (raw[start] == ' ' || raw[start] == '\n' || raw[start] == '\r' || raw[start] == '\t') {
		start++
	}
	if start >= len(raw) || raw[start] != '"' {
		return false
	}
	end := start + 1
	for end < len(raw) {
		if raw[end] == '"' && raw[end-1] != '\\' {
			break
		}
		end++
	}
	if end >= len(raw) {
		return false
	}
	candidate := append([]byte(nil), raw[:start]...)
	candidate = append(candidate, '"', '"')
	candidate = append(candidate, raw[end+1:]...)
	var compact bytes.Buffer
	if json.Compact(&compact, candidate) != nil {
		return false
	}
	sum := sha256.Sum256(compact.Bytes())
	return hex.EncodeToString(sum[:]) == state.IntegrityHash
}

func normalize(s *persistentState) {
	if s.LinkTokenHashes == nil {
		s.LinkTokenHashes = map[string]string{}
	}
	if s.ObjectOperations == nil {
		s.ObjectOperations = map[string]objectCreateOperation{}
	}
	if s.Objects == nil {
		s.Objects = map[string]Object{}
	}
	if s.Versions == nil {
		s.Versions = map[string][]Version{}
	}
	if s.Grants == nil {
		s.Grants = map[string]Grant{}
	}
	if s.Links == nil {
		s.Links = map[string]ShareLink{}
	}
	if s.AccessRequests == nil {
		s.AccessRequests = map[string]AccessRequest{}
	}
	if s.Comments == nil {
		s.Comments = map[string][]Comment{}
	}
	if s.Presence == nil {
		s.Presence = map[string]Presence{}
	}
	if s.AIJobs == nil {
		s.AIJobs = map[string]AIJob{}
	}
	if s.Sessions == nil {
		s.Sessions = map[string]Session{}
	}
	if s.WalletChallenges == nil {
		s.WalletChallenges = map[string]PendingWalletChallenge{}
	}
	if s.Nonces == nil {
		s.Nonces = map[string]time.Time{}
	}
	if s.Audit == nil {
		s.Audit = []AuditEvent{}
	}
	if s.MultipartUploads == nil {
		s.MultipartUploads = map[string]MultipartUpload{}
	}
	if s.BlobDeletions == nil {
		s.BlobDeletions = map[string]BlobDeletion{}
	}
	if s.DirectUploads == nil {
		s.DirectUploads = map[string]DirectUpload{}
	}
	if s.StorageTransitions == nil {
		s.StorageTransitions = map[string]StorageTransition{}
	}
	for objectID, versions := range s.Versions {
		for index, version := range versions {
			if version.StorageClass == "" {
				version.StorageClass = StorageClassHot
			}
			if version.StorageClassVersion == 0 {
				version.StorageClassVersion = 1
			}
			if version.StorageReadMode == "" {
				version.StorageReadMode = StorageReadImmediate
			}
			versions[index] = version
		}
		s.Versions[objectID] = versions
	}
	for id, object := range s.Objects {
		if object.Kind == KindFolder {
			continue
		}
		if _, version, err := currentVersionIndex(*s, object); err == nil {
			syncObjectStorageSummary(&object, version)
		} else if metadataOnlyWithoutVersion(*s, object) {
			object.StorageClass = ""
			object.StorageClassVersion = 0
			object.StorageReadMode = ""
			object.StorageClassUpdatedAt = nil
		}
		s.Objects[id] = object
	}
	if s.Usage == nil {
		s.Usage = map[string]UsageCounters{}
	}
	if s.DataErasures == nil {
		s.DataErasures = map[string]DataErasureReceipt{}
	}
}

func stateIntegrity(s persistentState) (string, error) {
	s.IntegrityHash = ""
	b, err := json.Marshal(s)
	if err != nil {
		return "", err
	}
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:]), nil
}

func saveState(path string, s *persistentState) error {
	return saveStateWithDirectorySync(path, s, syncObjectDirectory)
}

// saveStateWithOwner serializes the same schema and integrity hash as the
// normal store while publishing through the held data-directory descriptor.
// Callers must hold the original journal transaction across this operation.
func saveStateWithOwner(owner *cloudDataOwner, name string, s *persistentState, syncAfterRename func() error) error {
	if owner == nil || s == nil {
		return ErrInvalid
	}
	h, err := stateIntegrity(*s)
	if err != nil {
		return err
	}
	s.IntegrityHash = h
	body, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	return owner.replaceOriginalFile(name, body, syncAfterRename)
}

func saveStateWithDirectorySync(path string, s *persistentState, syncDirectory func(string) error) error {
	h, err := stateIntegrity(*s)
	if err != nil {
		return err
	}
	s.IntegrityHash = h
	b, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".cloud-state-*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	defer os.Remove(tmp)
	if err := f.Chmod(0o600); err != nil {
		f.Close()
		return err
	}
	if _, err := f.Write(b); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		return err
	}
	if err := syncDirectory(dir); err != nil {
		return errors.Join(errObjectCommitUnknown, err)
	}
	return nil
}

func writeBlob(root, hash string, content []byte) (string, error) {
	return writeBlobInRoot(root, hash, content)
}

func writeScopedBlob(root, scope, hash string, content []byte) (string, error) {
	return writeObjectBlob(root, scope, hash, content, syncObjectDirectory)
}
func writeBlobInRoot(root, hash string, content []byte) (string, error) {
	return writeObjectBlob(root, "", hash, content, syncObjectDirectory)
}

// The configured root has an existing parent (the service state directory by
// default). Every new directory entry below that boundary is synced, including
// on retries, before a blob is allowed to back a version. No ancestor is guessed.
func makeObjectBlobDirectory(root, scope, hash string, syncDirectory func(string) error) (string, error) {
	root, err := filepath.Abs(root)
	if err != nil {
		return "", err
	}
	parent := filepath.Dir(root)
	info, err := os.Lstat(parent)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return "", errors.New("object root requires an existing directory parent")
	}
	dirs := []string{root}
	if scope != "" {
		if !validObjectScope(scope) {
			return "", ErrInvalid
		}
		dirs = append(dirs, filepath.Join(root, "scoped"), filepath.Join(root, "scoped", scope))
	}
	leaf := filepath.Join(dirs[len(dirs)-1], hash[:2])
	dirs = append(dirs, leaf)
	for _, dir := range dirs {
		if err := os.Mkdir(dir, 0700); err != nil && !errors.Is(err, os.ErrExist) {
			return "", err
		}
		info, err := os.Lstat(dir)
		if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return "", ErrDenied
		}
		// Even an existing entry may be the residue of an earlier failed sync.
		if err := syncDirectory(filepath.Dir(dir)); err != nil {
			return "", err
		}
	}
	return leaf, nil
}
func writeObjectBlob(root, scope, hash string, content []byte, syncDirectory func(string) error) (string, error) {
	if syncDirectory == nil || len(hash) != 64 || hash != strings.ToLower(hash) || hashBytes(content) != hash {
		return "", ErrInvalid
	}
	if _, err := hex.DecodeString(hash); err != nil {
		return "", ErrInvalid
	}
	dir, err := makeObjectBlobDirectory(root, scope, hash, syncDirectory)
	if err != nil {
		return "", err
	}
	path := filepath.Join(dir, hash)
	existing := func() (string, error) {
		b, err := os.ReadFile(path)
		if err != nil {
			return "", err
		}
		if hashBytes(b) != hash || !bytes.Equal(b, content) {
			return "", errors.New("existing object integrity mismatch")
		}
		// Content verification is not durability. Complete the original publication.
		if err = syncDirectory(dir); err != nil {
			return "", err
		}
		return path, nil
	}
	if _, err := os.Lstat(path); err == nil {
		return existing()
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", err
	}
	f, err := os.CreateTemp(dir, ".cloud-blob-*")
	if err != nil {
		return "", err
	}
	tmp := f.Name()
	defer os.Remove(tmp)
	if err = f.Chmod(0600); err != nil {
		f.Close()
		return "", err
	}
	if _, err = f.Write(content); err != nil {
		f.Close()
		return "", err
	}
	if err = f.Sync(); err != nil {
		f.Close()
		return "", err
	}
	if err = f.Close(); err != nil {
		return "", err
	}
	if err = os.Link(tmp, path); errors.Is(err, os.ErrExist) {
		return existing()
	} else if err != nil {
		return "", err
	}
	if err = syncDirectory(dir); err != nil {
		return "", err
	}
	return path, nil
}

func validLocalBlobRef(root, ref, hash string) (string, error) {
	if len(hash) != 64 || hash != strings.ToLower(hash) {
		return "", ErrInvalid
	}
	if _, err := hex.DecodeString(hash); err != nil {
		return "", ErrInvalid
	}
	clean, err := filepath.Abs(ref)
	if err != nil {
		return "", err
	}
	base, err := filepath.Abs(root)
	if err != nil {
		return "", err
	}
	rel, err := filepath.Rel(base, clean)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return "", ErrDenied
	}
	parts := strings.Split(filepath.Clean(rel), string(filepath.Separator))
	legacy := len(parts) == 2 && parts[0] == hash[:2] && parts[1] == hash
	scoped := len(parts) == 4 && parts[0] == "scoped" && validObjectScope(parts[1]) && parts[2] == hash[:2] && parts[3] == hash
	if !legacy && !scoped {
		return "", ErrDenied
	}
	return clean, nil
}

func readBlob(path, expected string) ([]byte, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	h := sha256.Sum256(b)
	if hex.EncodeToString(h[:]) != expected {
		return nil, errors.New("object integrity verification failed")
	}
	return b, nil
}
