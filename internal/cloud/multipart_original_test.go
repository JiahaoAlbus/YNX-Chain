package cloud

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func TestP04MultipartOriginalConcurrentCold(t *testing.T) {
	s := p04Service(t)
	dir := filepath.Dir(s.cfg.StatePath)
	request := "PUBLIC_REQUEST_123456789"
	input := CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.bin"}
	var wg sync.WaitGroup
	results := make(chan error, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := s.initiateMultipartOriginal(p04Owner, request, input, 1, hashBytes([]byte("x")))
			results <- err
		}()
	}
	wg.Wait()
	close(results)
	success, retired := 0, 0
	for err := range results {
		if err == nil {
			success++
		} else if errors.Is(err, errObjectOperationRetired) {
			retired++
		} else {
			t.Fatal(err)
		}
	}
	if success != 1 || retired != 1 || len(s.state.MultipartUploads) != 1 {
		t.Fatal("original entered more than once", success, retired)
	}
	original, err := s.observeMultipartOriginal(p04Owner, "cloud", request)
	if err != nil || original.Outcome != "COMMITTED" || original.Upload == nil || original.Upload.ID != original.UploadID {
		t.Fatal(original, err)
	}
	if _, err = s.GetObjectOperation(p04Owner, "cloud", request); !errors.Is(err, ErrNotFound) {
		t.Fatal("multipart confused with object operation", err)
	}
	if _, err = s.initiateMultipartOriginal(p04Owner, request, CreateObjectRequest{Kind: KindFile, Name: "different"}, 1, hashBytes([]byte("x"))); !errors.Is(err, errObjectOperationConflict) {
		t.Fatal("changed input accepted", err)
	}
	if other, err := s.observeMultipartOriginal(viewer, "cloud", request); err != nil || other.Outcome != "UNKNOWN" || other.UploadID != "" {
		t.Fatal("other actor observed original", other, err)
	}
	u := s.state.MultipartUploads[original.UploadID]
	changed := u
	changed.ExpectedHash = hashBytes([]byte("y"))
	s.state.MultipartUploads[u.ID] = changed
	if observed, err := s.observeMultipartOriginal(p04Owner, "cloud", request); err != nil || observed.Outcome != "UNKNOWN" || observed.UploadID != "" {
		t.Fatal("changed original input was confirmed", observed, err)
	}
	s.state.MultipartUploads[u.ID] = u
	if _, err = s.PutMultipartPart(context.Background(), p04Owner, original.UploadID, 1, []byte("x"), hashBytes([]byte("x"))); err != nil {
		t.Fatal(err)
	}
	observed, err := s.observeMultipartOriginal(p04Owner, "cloud", request)
	encoded, marshalErr := json.Marshal(observed)
	if err != nil || marshalErr != nil || observed.Outcome != "COMMITTED" || strings.Contains(string(encoded), `"ref"`) || strings.Contains(string(encoded), `"parts"`) {
		t.Fatal("original observation exposed storage references", err, marshalErr)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	cold, err := s.observeMultipartOriginal(p04Owner, "cloud", request)
	if err != nil || cold.Outcome != "COMMITTED" || cold.UploadID != original.UploadID || len(s.state.MultipartUploads) != 1 {
		t.Fatal("cold original differs", cold, err)
	}
}

func TestP04MultipartOriginalHTTPUnknownAndPermissions(t *testing.T) {
	cfg := p04PrivateHostConfig(t)
	cfg.Cloud.WalletVerifier = acceptWallet{}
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
	server, _ := h.Server()
	writeToken, _, err := s.CreateSession(context.Background(), testWalletEnvelope(t, s, "cloud", "PUBLIC_MPO_WRITE", []string{"files.write"}))
	if err != nil {
		t.Fatal(err)
	}
	readToken, _, err := s.CreateSession(context.Background(), testWalletEnvelope(t, s, "cloud", "PUBLIC_MPO_READ", []string{"files.read"}))
	if err != nil {
		t.Fatal(err)
	}
	request := "PUBLIC_REQUEST_987654321"
	cause := errors.New("PUBLIC original sync failure")
	s.cfg.stateDirectorySync = func(string) error { return cause }
	if _, err = s.initiateMultipartOriginal(owner, request, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.bin"}, 1, hashBytes([]byte("x"))); !errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, cause) {
		t.Fatal("original UNKNOWN lost cause", err)
	}
	get := func(token string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, "/api/v1/multipart-operations/"+request, nil)
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		server.Handler().ServeHTTP(w, r)
		return w
	}
	if w := get(writeToken); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"outcome":"UNKNOWN"`) {
		t.Fatal("HTTP unknown lost", w.Code, w.Body.String())
	}
	if w := get(readToken); w.Code != http.StatusForbidden {
		t.Fatal("scope widened", w.Code, w.Body.String())
	}
	p04ClosePrivateHost(t, h)
	h = nil
	h, err = OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	s, _ = h.Service()
	server, _ = h.Server()
	if w := get(writeToken); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"outcome":"UNKNOWN"`) {
		t.Fatal("cold HTTP unknown lost", w.Code, w.Body.String())
	}
	obs, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || obs.Action != "multipart.initiate" || obs.Outcome != "COMMITTED" {
		t.Fatal(obs, err)
	}
	if w := get(writeToken); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"outcome":"COMMITTED"`) {
		t.Fatal("reconciled HTTP missing", w.Code, w.Body.String())
	}
}

func TestP04MultipartOriginalRetiredRequiresCurrentParentAuthority(t *testing.T) {
	s := p04Service(t)
	dir := filepath.Dir(s.cfg.StatePath)
	folder, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFolder, Name: "PUBLIC_FOLDER"})
	if err != nil {
		t.Fatal(err)
	}
	grant, err := s.Grant(p04Owner, folder.ID, p04Other, "editor", nil)
	if err != nil {
		t.Fatal(err)
	}
	const request = "PUBLIC_RETIRED_PARENT_REQUEST"
	upload, err := s.initiateMultipartOriginal(p04Other, request, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", ParentID: folder.ID}, 1, hashBytes([]byte("x")))
	if err != nil {
		t.Fatal(err)
	}
	if err = s.CancelMultipart(p04Other, upload.ID); err != nil {
		t.Fatal(err)
	}
	observed, err := s.observeMultipartOriginal(p04Other, "cloud", request)
	if err != nil || observed.Outcome != "UNAVAILABLE" || observed.UploadID != upload.ID || !strings.HasPrefix(observed.SelectionFingerprint, "multipart.initiate/v1:") {
		t.Fatal("original retired observation", observed, err)
	}
	if _, err = s.RevokeGrant(p04Owner, folder.ID, grant.ID); err != nil {
		t.Fatal(err)
	}
	denied, err := s.observeMultipartOriginal(p04Other, "cloud", request)
	if !errors.Is(err, ErrDenied) || denied.UploadID != "" || denied.SelectionFingerprint != "" {
		t.Fatal("revoked parent disclosed original", denied, err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	denied, err = s.observeMultipartOriginal(p04Other, "cloud", request)
	if !errors.Is(err, ErrDenied) || denied.UploadID != "" || denied.SelectionFingerprint != "" {
		t.Fatal("cold revoked parent disclosed original", denied, err)
	}
}
