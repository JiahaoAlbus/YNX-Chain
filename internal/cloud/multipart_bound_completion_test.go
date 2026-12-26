package cloud

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type p04BoundCountStore struct {
	ObjectStore
	reads atomic.Int32
}

func TestP04MultipartBoundLargeOriginalColdReadback(t *testing.T) {
	s := p04Service(t)
	dir := filepath.Dir(s.cfg.StatePath)
	body := bytes.Repeat([]byte("P"), MaxUploadBytes+1)
	const initID = "PUBLIC_LARGE_INIT_00001"
	u, err := s.initiateMultipartOriginal(p04Owner, initID, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.bin"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	parts := []multipartBoundPart{{Number: 1, RequestID: "PUBLIC_LARGE_PART_00001"}, {Number: 2, RequestID: "PUBLIC_LARGE_PART_00002"}}
	for i, b := range [][]byte{body[:MaxUploadBytes], body[MaxUploadBytes:]} {
		if _, err = s.putMultipartPartOriginal(context.Background(), p04Owner, u.ID, parts[i].RequestID, i+1, b, hashBytes(b)); err != nil {
			t.Fatal(err)
		}
	}
	obj, err := s.completeMultipartWithBindings(context.Background(), p04Owner, u.ID, "PUBLIC_LARGE_COMPLETE_00001", []int{1, 2}, parts)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	view, err := s.GetMultipartCompletion(p04Owner, u.ID)
	if err != nil || view.Outcome != "COMMITTED" || view.ObjectID != obj.ID {
		t.Fatal("cold completion", view, err)
	}
	_, got, err := s.Content(p04Owner, obj.ID, 0)
	if err != nil || !bytes.Equal(got, body) {
		t.Fatalf("cold content differs: %v bytes=%d", err, len(got))
	}
	for _, part := range parts {
		v, e := s.observeMultipartPartOriginal(p04Owner, "cloud", part.RequestID)
		if e != nil || v.Outcome != "COMMITTED" {
			t.Fatal("cold part", v, e)
		}
	}
}

func (s *p04BoundCountStore) Get(ctx context.Context, ref, hash string) ([]byte, error) {
	s.reads.Add(1)
	return s.ObjectStore.Get(ctx, ref, hash)
}

func TestP04MultipartBoundCompletionRejectsReplacedParts(t *testing.T) {
	cfg := p04PrivateHostConfig(t)
	cfg.Cloud.WalletVerifier = acceptWallet{}
	h, err := OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer p04ClosePrivateHost(t, h)
	s, _ := h.Service()
	body := []byte("ABCD")
	u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC"}, 4, hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	for i, p := range [][]byte{[]byte("AB"), []byte("CD")} {
		id := []string{"PUBLIC_ORIGINAL_PART_A", "PUBLIC_ORIGINAL_PART_B"}[i]
		if _, err = s.putMultipartPartOriginal(context.Background(), p04Owner, u.ID, id, i+1, p, hashBytes(p)); err != nil {
			t.Fatal(err)
		}
	}
	// A later caller overwrites the same numbers with a different split of the
	// identical full bytes; total hash and numeric ordering still match.
	for i, p := range [][]byte{[]byte("A"), []byte("BCD")} {
		if _, err = s.PutMultipartPart(context.Background(), p04Owner, u.ID, i+1, p, hashBytes(p)); err != nil {
			t.Fatal(err)
		}
	}
	for _, id := range []string{"PUBLIC_ORIGINAL_PART_A", "PUBLIC_ORIGINAL_PART_B"} {
		v, e := s.observeMultipartPartOriginal(p04Owner, "cloud", id)
		if e != nil || v.Outcome != "COMMITTED" {
			t.Fatal("historical original missing", v, e)
		}
	}
	envelope := testWalletEnvelope(t, s, "cloud", "PUBLIC_BOUND_COMPLETE", []string{"files.write"})
	envelope.WalletApproval.Account = p04Owner
	challenge, err := s.CreateWalletChallenge(envelope.AuthorizationRequest, envelope.WalletApproval)
	if err != nil {
		t.Fatal(err)
	}
	envelope.GatewayCompletion.Challenge = challenge
	token, _, err := s.CreateSession(context.Background(), envelope)
	if err != nil {
		t.Fatal(err)
	}
	makeToken := func(account, nonce, product, scope string) string {
		t.Helper()
		e := testWalletEnvelope(t, s, product, nonce, []string{scope})
		e.WalletApproval.Account = account
		c, e2 := s.CreateWalletChallenge(e.AuthorizationRequest, e.WalletApproval)
		if e2 != nil {
			t.Fatal(e2)
		}
		e.GatewayCompletion.Challenge = c
		tok, _, e2 := s.CreateSession(context.Background(), e)
		if e2 != nil {
			t.Fatal(e2)
		}
		return tok
	}
	readToken := makeToken(p04Owner, "PUBLIC_BOUND_READ", "cloud", "files.read")
	otherToken := makeToken(p04Other, "PUBLIC_BOUND_OTHER", "cloud", "files.write")
	docsToken := makeToken(p04Owner, "PUBLIC_BOUND_DOCS", "docs", "documents.write")
	store := &p04BoundCountStore{ObjectStore: s.cfg.ObjectStore}
	s.cfg.ObjectStore = store
	before, err := os.ReadFile(cfg.Cloud.StatePath)
	if err != nil {
		t.Fatal(err)
	}
	handler, _ := h.Handler()
	server := httptest.NewServer(handler)
	defer server.Close()
	data, _ := json.Marshal(map[string]any{"parts": []map[string]any{{"number": 1, "requestId": "PUBLIC_ORIGINAL_PART_A"}, {"number": 2, "requestId": "PUBLIC_ORIGINAL_PART_B"}}})
	endpoint := server.URL + "/api/v1/multipart/" + u.ID + "/bound-completion-operations/PUBLIC_BOUND_COMPLETE_01"
	for _, deniedToken := range []string{readToken, otherToken, docsToken} {
		r, e := http.NewRequest(http.MethodPut, endpoint, bytes.NewReader(data))
		if e != nil {
			t.Fatal(e)
		}
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Authorization", "Bearer "+deniedToken)
		response, e := server.Client().Do(r)
		if e != nil {
			t.Fatal(e)
		}
		_ = response.Body.Close()
		if response.StatusCode != http.StatusForbidden {
			t.Fatal("scope/account boundary", response.StatusCode)
		}
	}
	req, err := http.NewRequest(http.MethodPut, endpoint, bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusConflict {
		t.Fatal("changed original selection not rejected", resp.StatusCode)
	}
	if store.reads.Load() != 0 {
		t.Fatal("changed selection read provider", store.reads.Load())
	}
	after, err := os.ReadFile(cfg.Cloud.StatePath)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("changed selection mutated original", err)
	}
	current, err := s.GetMultipart(p04Owner, u.ID)
	if err != nil || current.Status != "active" {
		t.Fatal("rejected selection entered original", current.Status, err)
	}
}

func TestP04MultipartBoundCompletionExactIdentityAndCold(t *testing.T) {
	s := p04Service(t)
	dir := filepath.Dir(s.cfg.StatePath)
	body := []byte("ABCD")
	u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC"}, 4, hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	for i, p := range [][]byte{[]byte("AB"), []byte("CD")} {
		id := []string{"PUBLIC_OLD_PART_A_001", "PUBLIC_ORIGINAL_PART_B"}[i]
		if _, err = s.putMultipartPartOriginal(context.Background(), p04Owner, u.ID, id, i+1, p, hashBytes(p)); err != nil {
			t.Fatal(err)
		}
	}
	// Even byte-identical replacement is a distinct original part operation.
	if _, err = s.putMultipartPartOriginal(context.Background(), p04Owner, u.ID, "PUBLIC_NEW_PART_A_001", 1, []byte("AB"), hashBytes([]byte("AB"))); err != nil {
		t.Fatal(err)
	}
	old := []multipartBoundPart{{Number: 1, RequestID: "PUBLIC_OLD_PART_A_001"}, {Number: 2, RequestID: "PUBLIC_ORIGINAL_PART_B"}}
	reads := 0
	s.cfg.ObjectStore = p04CountMultipartReads{ObjectStore: s.cfg.ObjectStore, reads: &reads}
	before, err := os.ReadFile(s.cfg.StatePath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.completeMultipartWithBindings(context.Background(), p04Owner, u.ID, "PUBLIC_BOUND_WRONG_001", []int{1, 2}, old); !errors.Is(err, errObjectOperationConflict) {
		t.Fatal("replaced identity accepted", err)
	}
	if reads != 0 {
		t.Fatal("wrong original read provider", reads)
	}
	after, err := os.ReadFile(s.cfg.StatePath)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("rejected identity entered", err)
	}
	selected := []multipartBoundPart{{Number: 1, RequestID: "PUBLIC_NEW_PART_A_001"}, {Number: 2, RequestID: "PUBLIC_ORIGINAL_PART_B"}}
	obj, err := s.completeMultipartWithBindings(context.Background(), p04Owner, u.ID, "PUBLIC_BOUND_VALID_001", []int{1, 2}, selected)
	if err != nil {
		t.Fatal(err)
	}
	if reads != 2 {
		t.Fatal("selected parts not read exactly once", reads)
	}
	raw, _ := json.Marshal(selected)
	seen, err := s.GetMultipartCompletion(p04Owner, u.ID)
	if err != nil || seen.Outcome != "COMMITTED" || seen.ObjectID != obj.ID || seen.Selection == nil || seen.Selection.TokenSHA256 != hashBytes(raw) || seen.Selection.Role != "PUBLIC_BOUND_VALID_001" {
		t.Fatal("bound original mismatch", seen, err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	cold, err := s.GetMultipartCompletion(p04Owner, u.ID)
	if err != nil || cold.Selection == nil || cold.Selection.TokenSHA256 != hashBytes(raw) || cold.ObjectID != obj.ID {
		t.Fatal("cold original mismatch", cold, err)
	}
	other, err := s.GetMultipartCompletion(p04Other, u.ID)
	if err != nil || other.Outcome != "UNKNOWN" || other.ObjectID != "" {
		t.Fatal("cross-account observation", other, err)
	}
}
func TestP04MultipartBoundCompletionMissingLegacyBindingFailsClosed(t *testing.T) {
	s := p04Service(t)
	defer s.Close()
	body := []byte("PUBLIC")
	u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.putMultipartPartOriginal(context.Background(), p04Owner, u.ID, "PUBLIC_OLD_PART_0001", 1, body, hashBytes(body)); err != nil {
		t.Fatal(err)
	}
	// Simulate the retained older schema: it has the historical part ledger but
	// did not record which operation currently occupies this part number.
	s.mu.Lock()
	upload := s.state.MultipartUploads[u.ID]
	part := upload.Parts[1]
	part.OriginalRequestID = ""
	upload.Parts[1] = part
	s.state.MultipartUploads[u.ID] = upload
	err = s.persist("PUBLIC.legacy-part-fixture", p04Owner, "", nil)
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(s.cfg.StatePath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.completeMultipartWithBindings(context.Background(), p04Owner, u.ID, "PUBLIC_BOUND_LEGACY_01", []int{1}, []multipartBoundPart{{Number: 1, RequestID: "PUBLIC_OLD_PART_0001"}}); !errors.Is(err, errObjectOperationConflict) {
		t.Fatal("missing current binding guessed", err)
	}
	after, err := os.ReadFile(s.cfg.StatePath)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("old unknown mutated", err)
	}
	observation, err := s.observeMultipartPartOriginal(p04Owner, "cloud", "PUBLIC_OLD_PART_0001")
	if err != nil || observation.Outcome != "COMMITTED" {
		t.Fatal("legacy historical observation lost", observation, err)
	}
}
func TestP04MultipartBoundCompletionRollbackRejectsPartBinding(t *testing.T) {
	state := newState()
	state.MultipartUploads["PUBLIC"] = MultipartUpload{Parts: map[int]MultipartPart{1: {Number: 1, OriginalRequestID: "PUBLIC_ORIGINAL_PART"}}}
	if _, err := marshalLegacyState(1, state); err == nil || !strings.Contains(err.Error(), "original multipart part binding") {
		t.Fatal("legacy rollback discarded part identity", err)
	}
}

func TestP04MultipartBoundCompletionUnknownColdNoReplay(t *testing.T) {
	cfg := p04PrivateHostConfig(t)
	h, err := OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if h != nil {
			p04ClosePrivateHost(t, h)
		}
	}()
	s, _ := h.Service()
	body := []byte("PUBLIC")
	u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.putMultipartPartOriginal(context.Background(), p04Owner, u.ID, "PUBLIC_BOUND_PART_0001", 1, body, hashBytes(body)); err != nil {
		t.Fatal(err)
	}
	reads := 0
	s.cfg.ObjectStore = p04CountMultipartReads{ObjectStore: s.cfg.ObjectStore, reads: &reads}
	s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC bound completion sync failure") }
	parts := []multipartBoundPart{{Number: 1, RequestID: "PUBLIC_BOUND_PART_0001"}}
	if _, err = s.completeMultipartWithBindings(context.Background(), p04Owner, u.ID, "PUBLIC_BOUND_UNKNOWN_01", []int{1}, parts); !errors.Is(err, errObjectCommitUnknown) || reads != 0 {
		t.Fatal("prepare unknown", err, reads)
	}
	if v, e := s.GetMultipartCompletion(p04Owner, u.ID); e != nil || v.Outcome != "UNKNOWN" {
		t.Fatal("hot completion definite", v, e)
	}
	p04ClosePrivateHost(t, h)
	h = nil
	h, err = OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	s, _ = h.Service()
	s.cfg.ObjectStore = p04CountMultipartReads{ObjectStore: s.cfg.ObjectStore, reads: &reads}
	if v, e := s.GetMultipartCompletion(p04Owner, u.ID); e != nil || v.Outcome != "UNKNOWN" {
		t.Fatal("cold completion definite", v, e)
	}
	result, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || result.Action != "multipart.complete.prepare" || result.Outcome != "COMMITTED" {
		t.Fatal("prepare reconcile", result, err)
	}
	if _, err = s.completeMultipartWithBindings(context.Background(), p04Owner, u.ID, "PUBLIC_BOUND_UNKNOWN_01", []int{1}, parts); !errors.Is(err, errObjectCommitUnknown) || reads != 0 {
		t.Fatal("entered original replayed", err, reads)
	}
	if v, e := s.GetMultipartCompletion(p04Owner, u.ID); e != nil || v.Outcome != "UNKNOWN" {
		t.Fatal("prepare became completion", v, e)
	}
}
func TestP04MultipartBoundCompletionRequiresCurrentParent(t *testing.T) {
	s := p04Service(t)
	defer s.Close()
	body := []byte("PUBLIC")
	folder, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFolder, Name: "PUBLIC_FOLDER"})
	if err != nil {
		t.Fatal(err)
	}
	grant, err := s.Grant(p04Owner, folder.ID, p04Other, "editor", nil)
	if err != nil {
		t.Fatal(err)
	}
	u, err := s.InitiateMultipart(p04Other, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", ParentID: folder.ID}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.putMultipartPartOriginal(context.Background(), p04Other, u.ID, "PUBLIC_PARENT_PART_0001", 1, body, hashBytes(body)); err != nil {
		t.Fatal(err)
	}
	if _, err = s.RevokeGrant(p04Owner, folder.ID, grant.ID); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(s.cfg.StatePath)
	if err != nil {
		t.Fatal(err)
	}
	reads := 0
	s.cfg.ObjectStore = p04CountMultipartReads{ObjectStore: s.cfg.ObjectStore, reads: &reads}
	if _, err = s.completeMultipartWithBindings(context.Background(), p04Other, u.ID, "PUBLIC_PARENT_BOUND_001", []int{1}, []multipartBoundPart{{Number: 1, RequestID: "PUBLIC_PARENT_PART_0001"}}); !errors.Is(err, ErrDenied) || reads != 0 {
		t.Fatal("revoked parent admitted", err, reads)
	}
	after, err := os.ReadFile(s.cfg.StatePath)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("revoked parent entered original", err)
	}
}

type p04BoundPausedRead struct {
	ObjectStore
	entered chan struct{}
	release chan struct{}
}

func (s p04BoundPausedRead) Get(ctx context.Context, ref, hash string) ([]byte, error) {
	close(s.entered)
	select {
	case <-s.release:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	return s.ObjectStore.Get(ctx, ref, hash)
}
func TestP04MultipartBoundCompletionParentRevokedDuringRead(t *testing.T) {
	s := p04Service(t)
	defer s.Close()
	body := []byte("PUBLIC")
	folder, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFolder, Name: "PUBLIC_FOLDER"})
	if err != nil {
		t.Fatal(err)
	}
	grant, err := s.Grant(p04Owner, folder.ID, p04Other, "editor", nil)
	if err != nil {
		t.Fatal(err)
	}
	u, err := s.InitiateMultipart(p04Other, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", ParentID: folder.ID}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.putMultipartPartOriginal(context.Background(), p04Other, u.ID, "PUBLIC_PARENT_RACE_PART", 1, body, hashBytes(body)); err != nil {
		t.Fatal(err)
	}
	entered, release := make(chan struct{}), make(chan struct{})
	var once sync.Once
	defer once.Do(func() { close(release) })
	s.cfg.ObjectStore = p04BoundPausedRead{ObjectStore: s.cfg.ObjectStore, entered: entered, release: release}
	done := make(chan error, 1)
	go func() {
		_, e := s.completeMultipartWithBindings(context.Background(), p04Other, u.ID, "PUBLIC_PARENT_RACE_COMPLETE", []int{1}, []multipartBoundPart{{Number: 1, RequestID: "PUBLIC_PARENT_RACE_PART"}})
		done <- e
	}()
	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		t.Fatal("original part read did not enter")
	}
	if _, err = s.RevokeGrant(p04Owner, folder.ID, grant.ID); err != nil {
		t.Fatal(err)
	}
	once.Do(func() { close(release) })
	select {
	case err = <-done:
		if !errors.Is(err, ErrDenied) {
			t.Fatal("revoked parent committed", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("completion did not finish")
	}
	if observed, e := s.GetMultipartCompletion(p04Other, u.ID); e != nil || observed.Outcome != "UNKNOWN" {
		t.Fatal("entered original falsely settled", observed, e)
	}
	if len(s.state.Objects) != 1 {
		t.Fatal("completion created an object after revocation")
	}
}

func TestP04MultipartBoundCompletionLegacyNumbersDoNotBindIDs(t *testing.T) {
	s := p04Service(t)
	defer s.Close()
	body := []byte("ABCD")
	u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	for i, p := range [][]byte{[]byte("AB"), []byte("CD")} {
		id := []string{"PUBLIC_V1_ORIGINAL_A", "PUBLIC_V1_ORIGINAL_B"}[i]
		if _, err = s.putMultipartPartOriginal(context.Background(), p04Owner, u.ID, id, i+1, p, hashBytes(p)); err != nil {
			t.Fatal(err)
		}
	}
	for i, p := range [][]byte{[]byte("A"), []byte("BCD")} {
		if _, err = s.PutMultipartPart(context.Background(), p04Owner, u.ID, i+1, p, hashBytes(p)); err != nil {
			t.Fatal(err)
		}
	}
	obj, err := s.completeMultipartOriginal(context.Background(), p04Owner, u.ID, "PUBLIC_V1_COMPLETION_001", []int{1, 2})
	if err != nil {
		t.Fatal(err)
	}
	observed, err := s.GetMultipartCompletion(p04Owner, u.ID)
	if err != nil || observed.Selection == nil || observed.Selection.TokenSHA256 != hashBytes([]byte("[1,2]")) || observed.ObjectID != obj.ID {
		t.Fatal("legacy numeric selection changed", observed, err)
	}
	_, actual, err := s.Content(p04Owner, obj.ID, 0)
	if err != nil || !bytes.Equal(actual, body) {
		t.Fatal("legacy fixture did not preserve total hash", err)
	}
}
