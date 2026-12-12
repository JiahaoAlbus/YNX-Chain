package aiproduct

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type storedMessage struct {
	Message
	Content string `json:"-"`
	Nonce   string `json:"nonce"`
	Cipher  string `json:"cipher"`
}

type storedAttachment struct {
	Attachment
	Nonce  string `json:"nonce"`
	Cipher string `json:"cipher"`
}

type persistentState struct {
	WebDAVDeliveries    map[string]storedTaskWebDAVDelivery            `json:"webdavDeliveries,omitempty"`
	TaskActionOutcomes  map[string]storedTaskActionOutcome             `json:"taskActionOutcomes,omitempty"`
	Tasks               map[string]TaskRecord                          `json:"tasks,omitempty"`
	TaskEvents          map[string][]TaskEvent                         `json:"taskEvents,omitempty"`
	TaskRuns            map[string]taskModelRun                        `json:"taskRuns,omitempty"`
	AgentConfigurations map[string]AgentConfiguration                  `json:"agentConfigurations,omitempty"`
	ProviderCredentials map[string]map[string]storedProviderCredential `json:"providerCredentials,omitempty"`
	Version             int                                            `json:"version"`
	Conversations       map[string]Conversation                        `json:"conversations"`
	Messages            map[string][]storedMessage                     `json:"messages"`
	Attachments         map[string][]storedAttachment                  `json:"attachments"`
	Policies            map[string]DataPolicy                          `json:"policies"`
	Permissions         map[string]PermissionRecord                    `json:"permissions"`
	Actions             map[string]ActionRecord                        `json:"actions"`
	Appeals             map[string]Appeal                              `json:"appeals"`
	Audits              []AuditRecord                                  `json:"audits"`
	AuditSequence       uint64                                         `json:"auditSequence"`
	Challenges          map[string]WalletChallenge                     `json:"walletChallenges"`
	Sessions            map[string]ProductSession                      `json:"sessions"`
	FormalRequests      map[string]FormalWalletRequestRecord           `json:"formalWalletRequests"`
	FormalChallenges    map[string]FormalGatewayChallengeRecord        `json:"formalGatewayChallenges"`
	AppliedBackups      map[string]time.Time                           `json:"appliedBackups,omitempty"`
}

type Store struct {
	mu                sync.Mutex
	authorityEpoch    atomic.Pointer[taskStoreEpoch]
	taskOutcomeIndex  atomic.Pointer[taskActionOutcomeIndex]
	taskActionStaging bool
	// syncStateDir is nil in production; tests use it to exercise a failure
	// after rename without touching any real product state.
	syncStateDir     func(*os.File) error
	path             string
	aead             cipher.AEAD
	browserCookieKey []byte
	now              func() time.Time
	state            persistentState
}

// stateAfterRenameError means the replacement is visible but its directory
// entry may not be durable. Callers must preserve the outcome as uncertain.
type stateAfterRenameError struct{ cause error }

func (e *stateAfterRenameError) Error() string { return e.cause.Error() }
func (e *stateAfterRenameError) Unwrap() error { return e.cause }

// policyPersistenceError separates a valid request that could not be saved
// from a policy validation error. Its cause retains the persistence first cause.
type policyPersistenceError struct{ cause error }

func (e *policyPersistenceError) Error() string { return e.cause.Error() }
func (e *policyPersistenceError) Unwrap() error { return e.cause }

// branchPersistenceError distinguishes a storage failure from invalid branch
// input; its wrapped cause retains whether rename had already completed.
type branchPersistenceError struct{ cause error }

func (e *branchPersistenceError) Error() string { return e.cause.Error() }
func (e *branchPersistenceError) Unwrap() error { return e.cause }

// conversationDeletePersistenceError preserves an uncertain deletion outcome.
type conversationDeletePersistenceError struct{ cause error }

func (e *conversationDeletePersistenceError) Error() string { return e.cause.Error() }
func (e *conversationDeletePersistenceError) Unwrap() error { return e.cause }

type conversationCreatePersistenceError struct{ cause error }

func (e *conversationCreatePersistenceError) Error() string { return e.cause.Error() }
func (e *conversationCreatePersistenceError) Unwrap() error { return e.cause }

type conversationUpdatePersistenceError struct{ cause error }

func (e *conversationUpdatePersistenceError) Error() string { return e.cause.Error() }
func (e *conversationUpdatePersistenceError) Unwrap() error { return e.cause }

type attachmentPersistenceError struct{ cause error }

func (e *attachmentPersistenceError) Error() string { return e.cause.Error() }
func (e *attachmentPersistenceError) Unwrap() error { return e.cause }

type accountDeletePersistenceError struct{ cause error }

func (e *accountDeletePersistenceError) Error() string { return e.cause.Error() }
func (e *accountDeletePersistenceError) Unwrap() error { return e.cause }

func NewStore(path string, key []byte) (*Store, error) {
	if !filepath.IsAbs(path) || filepath.Clean(path) == string(filepath.Separator) {
		return nil, errors.New("AI product state path must be an absolute file path")
	}
	if len(key) != 32 {
		return nil, errors.New("AI product content key must be exactly 32 bytes")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write([]byte("YNX AI browser SSO cookie key v1"))
	s := &Store{path: path, aead: aead, now: time.Now, browserCookieKey: mac.Sum(nil)}
	s.authorityEpoch.Store(&taskStoreEpoch{})
	if err := s.load(); err != nil {
		return nil, err
	}
	s.refreshTaskOutcomeIndexLocked()
	return s, nil
}

func emptyState() persistentState {
	return persistentState{Version: 1, Conversations: map[string]Conversation{}, Messages: map[string][]storedMessage{}, Attachments: map[string][]storedAttachment{}, Policies: map[string]DataPolicy{}, Permissions: map[string]PermissionRecord{}, Actions: map[string]ActionRecord{}, Appeals: map[string]Appeal{}, Audits: []AuditRecord{}, Challenges: map[string]WalletChallenge{}, Sessions: map[string]ProductSession{}, FormalRequests: map[string]FormalWalletRequestRecord{}, FormalChallenges: map[string]FormalGatewayChallengeRecord{}, AppliedBackups: map[string]time.Time{}}
}

func (s *Store) load() error {
	raw, err := os.ReadFile(s.path)
	if errors.Is(err, os.ErrNotExist) {
		s.state = emptyState()
		return s.saveLocked()
	}
	if err != nil {
		return err
	}
	if err := json.Unmarshal(raw, &s.state); err != nil {
		return fmt.Errorf("decode AI product state: %w", err)
	}
	return normalizePersistentState(&s.state)
}

func (s *Store) saveLocked() error {
	if s.taskActionStaging {
		return nil // only the closed local action executor holds mu here
	}
	// Invalidate held read snapshots before any persistence attempt, including
	// failures. Current() can now be checked under mu without re-locking or IO.
	s.authorityEpoch.Store(&taskStoreEpoch{})
	return s.persistStateLocked()
}

func (s *Store) persistStateLocked() error {
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(s.state, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(s.path), ".ai-state-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(raw); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, s.path); err != nil {
		return err
	}
	dir, err := os.Open(filepath.Dir(s.path))
	if err != nil {
		return &stateAfterRenameError{cause: err}
	}
	defer dir.Close()
	syncDir := s.syncStateDir
	if syncDir == nil {
		syncDir = (*os.File).Sync
	}
	if err := syncDir(dir); err != nil {
		return &stateAfterRenameError{cause: err}
	}
	s.refreshTaskOutcomeIndexLocked()
	return nil
}

func randomID(prefix string) string {
	b := make([]byte, 16)
	_, _ = io.ReadFull(rand.Reader, b)
	return prefix + "_" + base64.RawURLEncoding.EncodeToString(b)
}

func (s *Store) encrypt(account, conversationID, messageID, content string) (string, string, error) {
	nonce := make([]byte, s.aead.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return "", "", err
	}
	aad := []byte(account + "\x00" + conversationID + "\x00" + messageID)
	ciphertext := s.aead.Seal(nil, nonce, []byte(content), aad)
	return base64.RawStdEncoding.EncodeToString(nonce), base64.RawStdEncoding.EncodeToString(ciphertext), nil
}

func (s *Store) decrypt(account string, m storedMessage) (string, error) {
	nonce, err := base64.RawStdEncoding.DecodeString(m.Nonce)
	if err != nil || len(nonce) != s.aead.NonceSize() {
		return "", errors.New("encrypted conversation nonce is invalid")
	}
	ciphertext, err := base64.RawStdEncoding.DecodeString(m.Cipher)
	if err != nil {
		return "", err
	}
	aad := []byte(account + "\x00" + m.ConversationID + "\x00" + m.ID)
	plain, err := s.aead.Open(nil, nonce, ciphertext, aad)
	if err != nil {
		return "", errors.New("encrypted conversation content failed authentication")
	}
	return string(plain), nil
}

func (s *Store) CreateConversation(account, title string) (Conversation, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now().UTC()
	title = boundedText(title, 120)
	if title == "" {
		title = "New conversation"
	}
	p := s.policyLocked(account)
	c := Conversation{ID: randomID("conv"), Account: account, Title: title, CreatedAt: now, UpdatedAt: now, RetentionDays: p.RetentionDays}
	if _, exists := s.state.Conversations[c.ID]; exists {
		return Conversation{}, errors.New("conversation identifier collision")
	}
	previousAudits, previousSequence := slices.Clone(s.state.Audits), s.state.AuditSequence
	s.state.Conversations[c.ID] = c
	s.auditLocked(account, "conversation_created", c.ID, "metadata created")
	if err := s.saveLocked(); err != nil {
		var afterRename *stateAfterRenameError
		if !errors.As(err, &afterRename) {
			delete(s.state.Conversations, c.ID)
			s.state.Audits, s.state.AuditSequence = previousAudits, previousSequence
		}
		return c, &conversationCreatePersistenceError{cause: err}
	}
	return c, nil
}

func (s *Store) ListConversations(account string, archived bool) []Conversation {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.purgeLocked()
	out := []Conversation{}
	for _, c := range s.state.Conversations {
		if c.Account == account && c.Archived == archived {
			c.RetentionDeferred = s.retentionDeferredLocked(c)
			out = append(out, c)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].UpdatedAt.After(out[j].UpdatedAt) })
	return out
}

func (s *Store) SearchConversations(account, query string, archived bool) ([]Conversation, error) {
	query = strings.ToLower(strings.TrimSpace(query))
	if query == "" {
		return s.ListConversations(account, archived), nil
	}
	if len([]rune(query)) > 120 {
		return nil, errors.New("search query exceeds 120 characters")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.purgeLocked()
	out := []Conversation{}
	for _, c := range s.state.Conversations {
		if c.Account != account || c.Archived != archived {
			continue
		}
		c.RetentionDeferred = s.retentionDeferredLocked(c)
		matched := strings.Contains(strings.ToLower(c.Title), query)
		if !matched {
			for _, stored := range s.state.Messages[c.ID] {
				plain, err := s.decrypt(account, stored)
				if err != nil {
					return nil, err
				}
				if strings.Contains(strings.ToLower(plain), query) {
					matched = true
					break
				}
			}
		}
		if matched {
			out = append(out, c)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].UpdatedAt.After(out[j].UpdatedAt) })
	return out, nil
}

func (s *Store) Conversation(account, id string) (Conversation, []Message, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.state.Conversations[id]
	if !ok || c.Account != account {
		return Conversation{}, nil, os.ErrNotExist
	}
	c.RetentionDeferred = s.retentionDeferredLocked(c)
	messages := make([]Message, 0, len(s.state.Messages[id]))
	for _, stored := range s.state.Messages[id] {
		plain, err := s.decrypt(account, stored)
		if err != nil {
			return Conversation{}, nil, err
		}
		m := stored.Message
		m.Content = plain
		messages = append(messages, m)
	}
	return c, messages, nil
}

func (s *Store) RenameConversation(account, id, title string) (Conversation, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.state.Conversations[id]
	if !ok || c.Account != account {
		return Conversation{}, os.ErrNotExist
	}
	title = boundedText(title, 120)
	if title == "" {
		return Conversation{}, errors.New("title is required")
	}
	previous := c
	previousAudits, previousSequence := slices.Clone(s.state.Audits), s.state.AuditSequence
	c.Title, c.UpdatedAt = title, s.now().UTC()
	s.state.Conversations[id] = c
	s.auditLocked(account, "conversation_renamed", id, "title updated")
	if err := s.saveLocked(); err != nil {
		var afterRename *stateAfterRenameError
		if !errors.As(err, &afterRename) {
			s.state.Conversations[id] = previous
			s.state.Audits, s.state.AuditSequence = previousAudits, previousSequence
		}
		return c, &conversationUpdatePersistenceError{cause: err}
	}
	return c, nil
}

func (s *Store) ArchiveConversation(account, id string, archived bool) (Conversation, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.state.Conversations[id]
	if !ok || c.Account != account {
		return Conversation{}, os.ErrNotExist
	}
	previous := c
	previousAudits, previousSequence := slices.Clone(s.state.Audits), s.state.AuditSequence
	c.Archived, c.UpdatedAt = archived, s.now().UTC()
	s.state.Conversations[id] = c
	s.auditLocked(account, "conversation_archive_changed", id, fmt.Sprintf("archived=%t", archived))
	if err := s.saveLocked(); err != nil {
		var afterRename *stateAfterRenameError
		if !errors.As(err, &afterRename) {
			s.state.Conversations[id] = previous
			s.state.Audits, s.state.AuditSequence = previousAudits, previousSequence
		}
		return c, &conversationUpdatePersistenceError{cause: err}
	}
	return c, nil
}

func (s *Store) DeleteConversation(account, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.state.Conversations[id]
	if !ok || c.Account != account {
		return os.ErrNotExist
	}
	if s.conversationHasUnresolvedTaskLocked(account, id) {
		return errTaskEffectUnresolved
	}
	messages, hadMessages := s.state.Messages[id]
	attachments, hadAttachments := s.state.Attachments[id]
	previousAudits, previousSequence := slices.Clone(s.state.Audits), s.state.AuditSequence
	delete(s.state.Messages, id)
	delete(s.state.Attachments, id)
	delete(s.state.Conversations, id)
	s.auditLocked(account, "conversation_deleted", id, "encrypted content and metadata removed")
	if err := s.saveLocked(); err != nil {
		var afterRename *stateAfterRenameError
		if !errors.As(err, &afterRename) {
			s.state.Conversations[id] = c
			if hadMessages {
				s.state.Messages[id] = messages
			}
			if hadAttachments {
				s.state.Attachments[id] = attachments
			}
			s.state.Audits, s.state.AuditSequence = previousAudits, previousSequence
		}
		return &conversationDeletePersistenceError{cause: err}
	}
	return nil
}

// A task's original read and reconciliation paths require its conversation
// ACL. Removing the conversation while an effect is unresolved would make
// retained original records inaccessible without proving their outcome.
func (s *Store) conversationHasUnresolvedTaskLocked(account, conversationID string) bool {
	for _, outcome := range s.state.TaskActionOutcomes {
		if outcome.View.ConversationID == conversationID && (outcome.View.State == "PENDING" || outcome.View.State == "UNKNOWN") {
			return true
		}
	}
	for _, task := range s.state.Tasks {
		if task.Account != account || task.ConversationID != conversationID {
			continue
		}
		if task.Status == "RECONCILING" || s.taskHasUnresolvedEffectLocked(task.ID) {
			return true
		}
		for _, run := range s.state.TaskRuns {
			if run.Account != account || run.TaskID != task.ID {
				continue
			}
			if taskRunNeedsRecovery(run) {
				return true
			}
		}
	}
	return false
}

func taskRunNeedsRecovery(run taskModelRun) bool {
	if run.Active || run.ReturnState == taskModelReturnPending || taskRunHasUndeliveredAnswer(run) {
		return true
	}
	switch run.Status {
	case "PENDING", "WORKING", "NEEDS_APPROVAL", "UNKNOWN", "DISPATCHING", "RECONCILING", "RETURN_PENDING":
		return true
	}
	return false
}

func (s *Store) accountHasUnresolvedTaskLocked(account string) bool {
	for _, c := range s.state.Conversations {
		if c.Account == account && s.conversationHasUnresolvedTaskLocked(account, c.ID) {
			return true
		}
	}
	// Orphaned records are also retained. Their absence from a conversation
	// list is not proof that an original operation has settled.
	for _, outcome := range s.state.TaskActionOutcomes {
		if outcome.View.Principal.Account == account && (outcome.View.State == "PENDING" || outcome.View.State == "UNKNOWN") {
			return true
		}
	}
	for _, task := range s.state.Tasks {
		if task.Account == account && s.conversationHasUnresolvedTaskLocked(account, task.ConversationID) {
			return true
		}
	}
	for _, run := range s.state.TaskRuns {
		if run.Account == account && taskRunNeedsRecovery(run) {
			return true
		}
	}
	for _, action := range s.state.Actions {
		if action.Account == account && action.ToolStep != nil && s.taskHasUnresolvedEffectLocked(action.ToolStep.TaskID) {
			return true
		}
	}
	for _, delivery := range s.state.WebDAVDeliveries {
		if delivery.Account == account && (s.verifyWebDAVRecord(delivery) != nil || delivery.Receipt.State != "CONTENT_PRESENT") {
			return true
		}
	}
	return false
}

// BranchConversation creates a new encrypted conversation containing messages up
// to and including throughMessageID. Every message receives a fresh identifier
// and AEAD nonce so the branch cannot alias ciphertext or later mutations.
func (s *Store) BranchConversation(account, id, throughMessageID, title string) (Conversation, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	source, ok := s.state.Conversations[id]
	if !ok || source.Account != account {
		return Conversation{}, os.ErrNotExist
	}
	items := s.state.Messages[id]
	limit := len(items)
	if throughMessageID != "" {
		limit = -1
		for i, item := range items {
			if item.ID == throughMessageID {
				limit = i + 1
				break
			}
		}
		if limit < 0 {
			return Conversation{}, errors.New("branch message not found")
		}
	}
	if title = boundedText(title, 120); title == "" {
		title = boundedText(source.Title+" — branch", 120)
	}
	now := s.now().UTC()
	p := s.policyLocked(account)
	branch := Conversation{ID: randomID("conv"), Account: account, Title: title, CreatedAt: now, UpdatedAt: now, RetentionDays: p.RetentionDays}
	if _, exists := s.state.Conversations[branch.ID]; exists {
		return Conversation{}, errors.New("branch identifier collision")
	}
	if _, exists := s.state.Messages[branch.ID]; exists {
		return Conversation{}, errors.New("branch identifier collision")
	}
	previousAudits, previousSequence := slices.Clone(s.state.Audits), s.state.AuditSequence
	s.state.Conversations[branch.ID] = branch
	// Branching assigns fresh IDs. Remap an input only when its original user
	// message is unique, belongs to this source conversation, and was actually
	// copied before the reply. Legacy or inconsistent links remain absent.
	counts := make(map[string]int, limit)
	for _, stored := range items[:limit] {
		counts[stored.ID]++
	}
	copiedInputs := make(map[string]string)
	for _, stored := range items[:limit] {
		plain, err := s.decrypt(account, stored)
		if err != nil {
			delete(s.state.Conversations, branch.ID)
			delete(s.state.Messages, branch.ID)
			return Conversation{}, err
		}
		m := stored.Message
		m.ID, m.ConversationID, m.CreatedAt = randomID("msg"), branch.ID, now
		// A copied message is not the original generation operation.
		m.GenerationID = ""
		if m.Role == "assistant" && stored.ConversationID == id {
			m.InputMessageID = copiedInputs[m.InputMessageID]
		} else {
			m.InputMessageID = ""
		}
		nonce, cipherText, err := s.encrypt(account, branch.ID, m.ID, plain)
		if err != nil {
			delete(s.state.Conversations, branch.ID)
			delete(s.state.Messages, branch.ID)
			return Conversation{}, err
		}
		s.state.Messages[branch.ID] = append(s.state.Messages[branch.ID], storedMessage{Message: m, Nonce: nonce, Cipher: cipherText})
		if stored.Role == "user" && stored.ConversationID == id && stored.ID != "" && counts[stored.ID] == 1 {
			copiedInputs[stored.ID] = m.ID
		}
		branch.MessageCount++
	}
	if branch.MessageCount > 0 {
		branch.LastPreview = "Branched messages encrypted"
	}
	s.state.Conversations[branch.ID] = branch
	s.auditLocked(account, "conversation_branched", branch.ID, fmt.Sprintf("source=%s messages=%d", id, branch.MessageCount))
	if err := s.saveLocked(); err != nil {
		var afterRename *stateAfterRenameError
		if !errors.As(err, &afterRename) {
			delete(s.state.Conversations, branch.ID)
			delete(s.state.Messages, branch.ID)
			s.state.Audits, s.state.AuditSequence = previousAudits, previousSequence
		}
		return branch, &branchPersistenceError{cause: err}
	}
	return branch, nil
}

func (s *Store) AddAttachment(account, conversationID, name, mimeType string, data []byte) (Attachment, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.addAttachmentLocked(account, conversationID, name, mimeType, data)
}
func (s *Store) addAttachmentLocked(account, conversationID, name, mimeType string, data []byte) (Attachment, error) {
	if len(data) == 0 || len(data) > 256<<10 {
		return Attachment{}, errors.New("attachment must contain 1 to 262144 bytes")
	}
	allowed := map[string]bool{"text/plain": true, "text/markdown": true, "application/json": true}
	if !allowed[mimeType] {
		return Attachment{}, errors.New("only bounded plain text, Markdown, or JSON attachments are supported")
	}
	name = boundedText(name, 160)
	if name == "" {
		return Attachment{}, errors.New("attachment name is required")
	}
	c, ok := s.state.Conversations[conversationID]
	if !ok || c.Account != account {
		return Attachment{}, os.ErrNotExist
	}
	if len(s.state.Attachments[conversationID]) >= 8 {
		return Attachment{}, errors.New("a conversation may retain at most 8 attachments")
	}
	id := randomID("attachment")
	nonce, cipherText, err := s.encrypt(account, conversationID, id, string(data))
	if err != nil {
		return Attachment{}, err
	}
	hash := sha256.Sum256(data)
	a := Attachment{ID: id, ConversationID: conversationID, Name: name, MIMEType: mimeType, Size: len(data), SHA256: hex.EncodeToString(hash[:]), CreatedAt: s.now().UTC()}
	previous, hadPrevious := s.state.Attachments[conversationID]
	audits, sequence := slices.Clone(s.state.Audits), s.state.AuditSequence
	s.state.Attachments[conversationID] = append(s.state.Attachments[conversationID], storedAttachment{Attachment: a, Nonce: nonce, Cipher: cipherText})
	s.auditLocked(account, "attachment_stored", id, "bounded encrypted attachment stored")
	if err := s.saveLocked(); err != nil {
		var afterRename *stateAfterRenameError
		if !errors.As(err, &afterRename) {
			if hadPrevious {
				s.state.Attachments[conversationID] = previous
			} else {
				delete(s.state.Attachments, conversationID)
			}
			s.state.Audits, s.state.AuditSequence = audits, sequence
		}
		return Attachment{}, &attachmentPersistenceError{cause: err}
	}
	return a, nil
}

func (s *Store) Attachments(account, conversationID string) ([]Attachment, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.state.Conversations[conversationID]
	if !ok || c.Account != account {
		return nil, os.ErrNotExist
	}
	out := make([]Attachment, 0, len(s.state.Attachments[conversationID]))
	for _, stored := range s.state.Attachments[conversationID] {
		out = append(out, stored.Attachment)
	}
	return out, nil
}

func (s *Store) AttachmentContexts(account, conversationID string, ids []string) ([]AttachmentContext, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.state.Conversations[conversationID]
	if !ok || c.Account != account {
		return nil, os.ErrNotExist
	}
	wanted := map[string]bool{}
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		if wanted[id] {
			return nil, errors.New("attachment ids must be unique")
		}
		wanted[id] = true
	}
	out := make([]AttachmentContext, 0, len(wanted))
	for _, stored := range s.state.Attachments[conversationID] {
		if !wanted[stored.ID] {
			continue
		}
		plain, err := s.decrypt(account, storedMessage{Message: Message{ID: stored.ID, ConversationID: conversationID}, Nonce: stored.Nonce, Cipher: stored.Cipher})
		if err != nil {
			return nil, err
		}
		digest := sha256.Sum256([]byte(plain))
		if stored.ConversationID != conversationID || stored.Size != len([]byte(plain)) || stored.SHA256 != hex.EncodeToString(digest[:]) {
			return nil, errors.New("attachment content does not match stored metadata")
		}
		out = append(out, AttachmentContext{ID: stored.ID, Name: stored.Name, MIMEType: stored.MIMEType, Text: plain})
		delete(wanted, stored.ID)
	}
	if len(wanted) != 0 {
		return nil, errors.New("one or more attachments do not exist in this conversation")
	}
	return out, nil
}

func (s *Store) DeleteAttachment(account, conversationID, attachmentID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.state.Conversations[conversationID]
	if !ok || c.Account != account {
		return os.ErrNotExist
	}
	items := s.state.Attachments[conversationID]
	for i, stored := range items {
		if stored.ID == attachmentID {
			previous := slices.Clone(items)
			audits, sequence := slices.Clone(s.state.Audits), s.state.AuditSequence
			s.state.Attachments[conversationID] = append(items[:i], items[i+1:]...)
			s.auditLocked(account, "attachment_deleted", attachmentID, "encrypted attachment removed")
			if err := s.saveLocked(); err != nil {
				var afterRename *stateAfterRenameError
				if !errors.As(err, &afterRename) {
					s.state.Attachments[conversationID] = previous
					s.state.Audits, s.state.AuditSequence = audits, sequence
				}
				return &attachmentPersistenceError{cause: err}
			}
			return nil
		}
	}
	return os.ErrNotExist
}

var errGenerationAlreadyRecorded = errors.New("original generation is already recorded")

func (s *Store) generationRecordedLocked(account, generationID string) bool {
	for conversationID, messages := range s.state.Messages {
		conversation, ok := s.state.Conversations[conversationID]
		if !ok || conversation.Account != account {
			continue
		}
		for _, message := range messages {
			if message.Role == "user" && message.GenerationID == generationID {
				return true
			}
		}
	}
	return false
}

func (s *Store) GenerationRecorded(account, generationID string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return generationID != "" && s.generationRecordedLocked(account, generationID)
}

func (s *Store) AddMessage(account, conversationID string, m Message) (Message, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.state.Conversations[conversationID]
	if !ok || c.Account != account {
		return Message{}, os.ErrNotExist
	}
	// Check again under the same lock as the durable input write. The earlier
	// HTTP preflight avoids needless provider calls but cannot arbitrate races.
	if m.Role == "user" && m.GenerationID != "" && s.generationRecordedLocked(account, m.GenerationID) {
		return Message{}, errGenerationAlreadyRecorded
	}
	if m.ID == "" {
		m.ID = randomID("msg")
	}
	m.ConversationID = conversationID
	if m.CreatedAt.IsZero() {
		m.CreatedAt = s.now().UTC()
	}
	p := s.policyLocked(account)
	content := m.Content
	if !p.SaveEncryptedBody {
		content = "[content not retained by data policy]"
	}
	nonce, cipherText, err := s.encrypt(account, conversationID, m.ID, content)
	if err != nil {
		return Message{}, err
	}
	m.Content = ""
	previousConversation := c
	previousMessages, hadMessages := s.state.Messages[conversationID]
	previousAudits, previousSequence := slices.Clone(s.state.Audits), s.state.AuditSequence
	s.state.Messages[conversationID] = append(s.state.Messages[conversationID], storedMessage{Message: m, Nonce: nonce, Cipher: cipherText})
	c.MessageCount++
	c.UpdatedAt = m.CreatedAt
	if content != "[content not retained by data policy]" {
		c.LastPreview = "Latest message encrypted"
	} else {
		c.LastPreview = "Content not retained"
	}
	s.state.Conversations[conversationID] = c
	s.auditLocked(account, "message_stored", m.ID, "bounded encrypted content policy applied")
	m.Content = content
	if err := s.saveLocked(); err != nil {
		var afterRename *stateAfterRenameError
		if !errors.As(err, &afterRename) {
			s.state.Conversations[conversationID] = previousConversation
			if hadMessages {
				s.state.Messages[conversationID] = previousMessages
			} else {
				delete(s.state.Messages, conversationID)
			}
			s.state.Audits, s.state.AuditSequence = previousAudits, previousSequence
		}
		return Message{}, err
	}
	return m, nil
}

func (s *Store) Policy(account string) DataPolicy {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.policyLocked(account)
}

func (s *Store) policyLocked(account string) DataPolicy {
	if p, ok := s.state.Policies[account]; ok {
		return p
	}
	return DataPolicy{RetentionDays: 30, SaveEncryptedBody: true, AllowedContextTypes: []string{"conversation"}, UpdatedAt: s.now().UTC()}
}

func (s *Store) SetPolicy(account string, p DataPolicy) (DataPolicy, error) {
	if p.RetentionDays < 1 || p.RetentionDays > 90 {
		return DataPolicy{}, errors.New("retentionDays must be between 1 and 90")
	}
	allowed := map[string]bool{"conversation": true, "selected_chain_records": true, "selected_files": true, "selected_trust_records": true, selectedProductContext: true}
	seen := map[string]bool{}
	clean := []string{}
	for _, value := range p.AllowedContextTypes {
		value = strings.TrimSpace(value)
		if !allowed[value] {
			return DataPolicy{}, errors.New("unsupported context type")
		}
		if !seen[value] {
			seen[value] = true
			clean = append(clean, value)
		}
	}
	p.AllowedContextTypes, p.UpdatedAt = clean, s.now().UTC()
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, c := range s.state.Conversations {
		if c.Account == account && p.RetentionDays < c.RetentionDays && c.UpdatedAt.Before(s.now().UTC().Add(-time.Duration(p.RetentionDays)*24*time.Hour)) && s.conversationHasUnresolvedTaskLocked(account, c.ID) {
			return DataPolicy{}, errTaskEffectUnresolved
		}
	}
	// purgeLocked can delete conversations and their encrypted contents, and
	// auditLocked can append to the shared backing array. Preserve the exact
	// preimage until a replacement has actually been renamed into place.
	policies := maps.Clone(s.state.Policies)
	conversations := maps.Clone(s.state.Conversations)
	messages := maps.Clone(s.state.Messages)
	attachments := maps.Clone(s.state.Attachments)
	audits := slices.Clone(s.state.Audits)
	sequence := s.state.AuditSequence
	s.state.Policies[account] = p
	for id, c := range s.state.Conversations {
		if c.Account == account {
			c.RetentionDays = p.RetentionDays
			s.state.Conversations[id] = c
		}
	}
	s.auditLocked(account, "data_policy_updated", account, fmt.Sprintf("retention=%d encryptedBody=%t", p.RetentionDays, p.SaveEncryptedBody))
	s.purgeLocked()
	if err := s.saveLocked(); err != nil {
		var afterRename *stateAfterRenameError
		if !errors.As(err, &afterRename) {
			s.state.Policies, s.state.Conversations = policies, conversations
			s.state.Messages, s.state.Attachments = messages, attachments
			s.state.Audits, s.state.AuditSequence = audits, sequence
		}
		return DataPolicy{}, &policyPersistenceError{cause: err}
	}
	return p, nil
}

func (s *Store) SavePermission(record PermissionRecord) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.Permissions[record.ID] = record
	s.auditLocked(record.Account, "permission_recorded", record.ID, record.Status)
	return s.saveLocked()
}
func (s *Store) Permissions(account string) []PermissionRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []PermissionRecord{}
	for _, r := range s.state.Permissions {
		if r.Account == account {
			out = append(out, r)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.After(out[j].CreatedAt) })
	return out
}
func (s *Store) PermissionByGatewayID(account, gatewayID string) (PermissionRecord, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, record := range s.state.Permissions {
		if record.Account == account && record.GatewayID == gatewayID {
			return record, true
		}
	}
	return PermissionRecord{}, false
}
func (s *Store) SaveAction(record ActionRecord) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.Actions[record.ID] = record
	s.auditLocked(record.Account, "action_recorded", record.ID, record.Status)
	return s.saveLocked()
}
func (s *Store) Action(account, id string) (ActionRecord, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, ok := s.state.Actions[id]
	return r, ok && r.Account == account
}
func (s *Store) Actions(account string) []ActionRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []ActionRecord{}
	for _, r := range s.state.Actions {
		if r.Account == account {
			out = append(out, r)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.After(out[j].CreatedAt) })
	return out
}
func (s *Store) SaveAppeal(record Appeal) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.Appeals[record.ID] = record
	s.auditLocked(record.Account, "appeal_created", record.ID, "submitted for Trust review")
	return s.saveLocked()
}
func (s *Store) Appeals(account string) []Appeal {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []Appeal{}
	for _, r := range s.state.Appeals {
		if r.Account == account {
			out = append(out, r)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.After(out[j].CreatedAt) })
	return out
}
func (s *Store) Audits(account string) []AuditRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []AuditRecord{}
	for _, r := range s.state.Audits {
		if r.Account == account {
			out = append(out, r)
		}
	}
	return out
}

func (s *Store) Usage(account string) Usage {
	s.mu.Lock()
	defer s.mu.Unlock()
	u := Usage{MoneyKnown: true}
	for id, c := range s.state.Conversations {
		if c.Account != account {
			continue
		}
		for _, m := range s.state.Messages[id] {
			if m.Role != "assistant" {
				continue
			}
			u.Generations++
			u.InputTokensEstimate += m.Cost.InputTokensEstimate
			u.OutputTokensEstimate += m.Cost.OutputTokensEstimate
			u.ResourceUnits += m.Cost.ResourceUnits
			u.MoneyUSD += m.Cost.MoneyUSD
			u.MoneyKnown = u.MoneyKnown && m.Cost.MoneyKnown
		}
	}
	if u.Generations == 0 {
		u.MoneyKnown = false
	}
	return u
}

func (s *Store) DeleteAccount(account string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.accountHasUnresolvedTaskLocked(account) {
		return errTaskEffectUnresolved
	}
	previous := s.state
	// Work on distinct maps so a pre-rename failure can restore every removed
	// record and session without touching other accounts or later writes.
	s.state.Conversations = maps.Clone(s.state.Conversations)
	s.state.Messages = maps.Clone(s.state.Messages)
	s.state.Attachments = maps.Clone(s.state.Attachments)
	s.state.Permissions = maps.Clone(s.state.Permissions)
	s.state.Actions = maps.Clone(s.state.Actions)
	s.state.Appeals = maps.Clone(s.state.Appeals)
	s.state.Policies = maps.Clone(s.state.Policies)
	s.state.ProviderCredentials = maps.Clone(s.state.ProviderCredentials)
	s.state.Sessions = maps.Clone(s.state.Sessions)
	s.state.Challenges = maps.Clone(s.state.Challenges)
	s.state.Audits = slices.Clone(s.state.Audits)
	for id, c := range s.state.Conversations {
		if c.Account == account {
			delete(s.state.Conversations, id)
			delete(s.state.Messages, id)
			delete(s.state.Attachments, id)
		}
	}
	for id, r := range s.state.Permissions {
		if r.Account == account {
			delete(s.state.Permissions, id)
		}
	}
	for id, r := range s.state.Actions {
		if r.Account == account {
			delete(s.state.Actions, id)
		}
	}
	for id, r := range s.state.Appeals {
		if r.Account == account {
			delete(s.state.Appeals, id)
		}
	}
	delete(s.state.Policies, account)
	delete(s.state.ProviderCredentials, account)
	now := s.now().UTC()
	for id, session := range s.state.Sessions {
		if session.Account == account {
			session.Status = "revoked"
			session.RevokedAt = now
			s.state.Sessions[id] = session
		}
	}
	for id, challenge := range s.state.Challenges {
		if challenge.Account == account {
			delete(s.state.Challenges, id)
		}
	}
	s.auditLocked(account, "account_data_deleted", account, "conversation data, controls, permissions, appeals and provider credentials removed")
	if err := s.saveLocked(); err != nil {
		var afterRename *stateAfterRenameError
		if !errors.As(err, &afterRename) {
			s.state = previous
		}
		return &accountDeletePersistenceError{cause: err}
	}
	return nil
}

func (s *Store) auditLocked(account, eventType, objectID, detail string) {
	previous := ""
	if len(s.state.Audits) > 0 {
		previous = s.state.Audits[len(s.state.Audits)-1].Hash
	}
	s.state.AuditSequence++
	event := AuditRecord{Sequence: s.state.AuditSequence, Account: account, Type: eventType, ObjectID: objectID, Detail: boundedText(detail, 240), At: s.now().UTC(), PreviousHash: previous}
	copy := event
	copy.Hash = ""
	raw, _ := json.Marshal(copy)
	sum := sha256.Sum256(raw)
	event.Hash = hex.EncodeToString(sum[:])
	s.state.Audits = append(s.state.Audits, event)
	if len(s.state.Audits) > 10000 {
		s.state.Audits = append([]AuditRecord(nil), s.state.Audits[len(s.state.Audits)-10000:]...)
	}
}

func (s *Store) purgeLocked() {
	now := s.now().UTC()
	for id, c := range s.state.Conversations {
		cutoff := now.Add(-time.Duration(c.RetentionDays) * 24 * time.Hour)
		if c.UpdatedAt.Before(cutoff) {
			if s.conversationHasUnresolvedTaskLocked(c.Account, id) {
				continue
			}
			delete(s.state.Conversations, id)
			delete(s.state.Messages, id)
			delete(s.state.Attachments, id)
			s.auditLocked(c.Account, "retention_purge", id, "retention boundary reached")
		}
	}
}

func (s *Store) retentionDeferredLocked(c Conversation) bool {
	return c.UpdatedAt.Before(s.now().UTC().Add(-time.Duration(c.RetentionDays)*24*time.Hour)) && s.conversationHasUnresolvedTaskLocked(c.Account, c.ID)
}

func boundedText(value string, max int) string {
	value = strings.TrimSpace(value)
	r := []rune(value)
	if len(r) > max {
		return string(r[:max])
	}
	return value
}
