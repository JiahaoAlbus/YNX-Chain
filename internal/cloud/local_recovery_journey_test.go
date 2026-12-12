package cloud

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// PUBLIC verifier and capability are fixtures; this uses the real HTTP router,
// original state owner and actual local backup/restore, not live identities.
func TestP04LocalFolderShareOriginalBackupRestore(t *testing.T) {
	root := t.TempDir()
	source := filepath.Join(root, "source")
	backup := filepath.Join(root, "backup")
	restored := filepath.Join(root, "restored")
	cfg := Config{StatePath: filepath.Join(source, "state.json"), WalletVerifier: acceptWallet{}}
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if s != nil {
			_ = s.Close()
		}
	})
	cloud, _, err := s.CreateSession(context.Background(), testWalletEnvelope(t, s, "cloud", "PUBLIC_LOCAL_CLOUD", []string{"files.read", "files.write", "permissions.manage"}))
	if err != nil {
		t.Fatal(err)
	}
	docs, _, err := s.CreateSession(context.Background(), testWalletEnvelope(t, s, "docs", "PUBLIC_LOCAL_DOCS", []string{"documents.read", "documents.write", "sharing.manage"}))
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(NewServerWithLimits(s, ServerLimits{MaxConcurrent: 8, RequestsPerMinute: 10000}).Handler())
	t.Cleanup(func() { srv.Close() })
	call := func(method, path, token string, payload any, headers map[string]string) (int, []byte) {
		t.Helper()
		var body []byte
		if payload != nil {
			var e error
			body, e = json.Marshal(payload)
			if e != nil {
				t.Fatal(e)
			}
		}
		req, e := http.NewRequest(method, srv.URL+path, bytes.NewReader(body))
		if e != nil {
			t.Fatal(e)
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		resp, e := srv.Client().Do(req)
		if e != nil {
			t.Fatal(e)
		}
		defer resp.Body.Close()
		raw, e := io.ReadAll(resp.Body)
		if e != nil {
			t.Fatal(e)
		}
		return resp.StatusCode, raw
	}
	create := func(request string, payload CreateObjectRequest) Object {
		t.Helper()
		status, raw := call(http.MethodPost, "/api/v1/objects", cloud, payload, map[string]string{"Idempotency-Key": request})
		var obj Object
		if status != 201 || json.Unmarshal(raw, &obj) != nil || obj.ID == "" {
			t.Fatalf("create status=%d", status)
		}
		return obj
	}
	folder := create("PUBLIC_backup_folder_00001", CreateObjectRequest{Kind: KindFolder, Name: "PUBLIC folder"})
	fileRequest := "PUBLIC_backup_file_0000001"
	fileInput := CreateObjectRequest{ParentID: folder.ID, Kind: KindFile, Name: "PUBLIC file.txt", MIME: "text/plain", Content: []byte("PUBLIC version one")}
	file := create(fileRequest, fileInput)
	capability := "PUBLIC_share_local_recovery_0001"
	expires := time.Now().UTC().Add(time.Hour).Truncate(time.Millisecond)
	linkRequest := "PUBLIC_backup_link_0000001"
	linkBody := map[string]any{"tokenSHA256": hashBytes([]byte(capability)), "role": "viewer", "expiresAt": expires}
	linkURL := "/api/v1/objects/" + file.ID + "/links/original/" + linkRequest
	status, raw := call(http.MethodPost, linkURL, cloud, linkBody, map[string]string{"X-Expected-Revision": "1"})
	var linkOp ObjectOperationObservation
	if status != 200 || json.Unmarshal(raw, &linkOp) != nil || linkOp.Outcome != "COMMITTED" || linkOp.Link == nil {
		t.Fatalf("original link status=%d", status)
	}
	if status, _ = call(http.MethodGet, "/api/v1/objects/"+file.ID, docs, nil, nil); status != http.StatusForbidden && status != http.StatusNotFound {
		t.Fatalf("cross product status=%d", status)
	}
	srv.Close()
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s = nil
	if _, err = CreateRecoveryBackup(source, backup, "PUBLIC-local", time.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err = RestoreRecoveryBackup(backup, restored); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(filepath.Join(source, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	s, err = New(Config{StatePath: filepath.Join(restored, "state.json"), RequireExistingState: true, WalletVerifier: acceptWallet{}})
	if err != nil {
		t.Fatal(err)
	}
	srv = httptest.NewServer(NewServerWithLimits(s, ServerLimits{MaxConcurrent: 8, RequestsPerMinute: 10000}).Handler())
	status, raw = call(http.MethodGet, "/api/v1/objects?parentId="+folder.ID, cloud, nil, nil)
	var page ObjectPage
	if status != 200 || json.Unmarshal(raw, &page) != nil || len(page.Items) != 1 || page.Items[0].ID != file.ID {
		t.Fatalf("restored folder status=%d", status)
	}
	if status, _ = call(http.MethodGet, "/api/v1/objects/"+file.ID, docs, nil, nil); status != http.StatusForbidden && status != http.StatusNotFound {
		t.Fatalf("restored cross product status=%d", status)
	}
	if status, _ = call(http.MethodGet, "/api/v1/object-operations/"+fileRequest, docs, nil, nil); status != http.StatusForbidden && status != http.StatusNotFound {
		t.Fatalf("restored cross product original status=%d", status)
	}
	status, raw = call(http.MethodGet, "/api/v1/object-operations/"+fileRequest, cloud, nil, nil)
	var fileOp ObjectOperationObservation
	if status != 200 || json.Unmarshal(raw, &fileOp) != nil || fileOp.Outcome != "COMMITTED" || fileOp.ObjectID != file.ID {
		t.Fatalf("restored original file status=%d", status)
	}
	if same := create(fileRequest, fileInput); same.ID != file.ID {
		t.Fatal("original file replay created another object")
	}
	if status, _ = call(http.MethodPut, "/api/v1/objects/"+file.ID+"/content", cloud, "PUBLIC version two", map[string]string{"X-Expected-Revision": "1"}); status != 201 {
		t.Fatalf("updated file status=%d", status)
	}
	status, raw = call(http.MethodGet, "/api/v1/shares/"+capability+"/content", "", nil, nil)
	if status != 200 || string(raw) != "PUBLIC version one" {
		t.Fatalf("restored share status=%d", status)
	}
	status, raw = call(http.MethodGet, "/api/v1/object-operations/"+linkRequest, cloud, nil, nil)
	if status != 200 || json.Unmarshal(raw, &linkOp) != nil || linkOp.Outcome != "COMMITTED" || linkOp.Link == nil {
		t.Fatalf("restored original link status=%d", status)
	}
	if status, _ = call(http.MethodDelete, "/api/v1/objects/"+file.ID+"/links/"+linkOp.Link.ID, cloud, nil, nil); status != 200 {
		t.Fatalf("revoke status=%d", status)
	}
	if status, _ = call(http.MethodGet, "/api/v1/shares/"+capability+"/content", "", nil, nil); status != 403 {
		t.Fatalf("revoked share status=%d", status)
	}
	after, err := os.ReadFile(filepath.Join(source, "state.json"))
	if err != nil || !bytes.Equal(before, after) {
		t.Fatalf("original source changed: %v", err)
	}
}
