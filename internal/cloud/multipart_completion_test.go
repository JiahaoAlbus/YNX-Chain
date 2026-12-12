package cloud

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestP04MultipartCompletionPersistsOriginalBinding(t *testing.T) {
	s := p04Service(t)
	t.Cleanup(func() { _ = s.Close() })
	body := []byte("PUBLIC original upload")
	u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "public"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.PutMultipartPart(context.Background(), p04Owner, u.ID, 1, body, hashBytes(body)); err != nil {
		t.Fatal(err)
	}
	obj, err := s.CompleteMultipart(context.Background(), p04Owner, u.ID, []int{1})
	if err != nil {
		t.Fatal(err)
	}
	want := "multipart:" + hashBytes([]byte("cloud.multipart.complete/v1\x00"+p04Owner+"\x00cloud\x00"+u.ID))
	s.mu.Lock()
	op, ok := s.state.ObjectOperations[want]
	_, uploadStillExists := s.state.MultipartUploads[u.ID]
	s.mu.Unlock()
	if !ok || op.ObjectID != obj.ID || !strings.HasPrefix(want, "multipart:") || uploadStillExists {
		t.Fatalf("original binding missing or upload not retired: exists=%v bound=%q object=%q upload=%v", ok, op.ObjectID, obj.ID, uploadStillExists)
	}
	observed, err := s.GetMultipartCompletion(p04Owner, u.ID)
	if err != nil || observed.Outcome != "COMMITTED" || observed.ObjectID != obj.ID {
		t.Fatalf("original: %+v %v", observed, err)
	}
	other, err := s.GetMultipartCompletion(p04Other, u.ID)
	if err != nil || other.Outcome != "UNKNOWN" || other.ObjectID != "" {
		t.Fatalf("other actor: %+v %v", other, err)
	}
	server := NewServer(s)
	for _, tc := range []struct {
		session Session
		status  int
	}{
		{Session{Account: p04Owner, Product: "cloud", Scopes: []string{"files.write"}}, http.StatusOK},
		{Session{Account: p04Owner, Product: "cloud", Scopes: []string{"files.read"}}, http.StatusForbidden},
		{Session{Account: p04Owner, Product: "docs", Scopes: []string{"files.write"}}, http.StatusForbidden},
	} {
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		r.SetPathValue("upload", u.ID)
		w := httptest.NewRecorder()
		server.getMultipartCompletion(w, r, tc.session)
		if w.Code != tc.status {
			t.Fatalf("product/scope: %d want %d", w.Code, tc.status)
		}
	}
	if _, err = marshalLegacyState(1, s.state); err == nil || !strings.Contains(err.Error(), "multipart completion binding") {
		t.Fatalf("lossy rollback: %v", err)
	}
}

func TestP04MultipartCommitKillReconcilesOriginal(t *testing.T) {
	if os.Getenv("P04_MULTIPART_COMMIT_CHILD") == "1" {
		dir := os.Getenv("P04_MULTIPART_COMMIT_DIR")
		s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
		if err != nil {
			os.Exit(21)
		}
		body := []byte("PUBLIC original")
		u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "public"}, int64(len(body)), hashBytes(body))
		if err != nil {
			os.Exit(22)
		}
		if _, err = s.PutMultipartPart(context.Background(), p04Owner, u.ID, 1, body, hashBytes(body)); err != nil {
			os.Exit(23)
		}
		count := 0
		s.cfg.stateDirectorySync = func(path string) error {
			count++
			if count == 2 {
				fmt.Println("PUBLIC_COMMIT_RENAMED " + u.ID)
				_, _ = io.Copy(io.Discard, os.Stdin)
				return errors.New("PUBLIC interrupted")
			}
			return syncObjectDirectory(path)
		}
		_, _ = s.CompleteMultipart(context.Background(), p04Owner, u.ID, []int{1})
		os.Exit(24)
	}
	dir := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(exe, "-test.run=^TestP04MultipartCommitKillReconcilesOriginal$")
	cmd.Env = []string{"P04_MULTIPART_COMMIT_CHILD=1", "P04_MULTIPART_COMMIT_DIR=" + dir}
	in, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = in.Close()
		if cmd.ProcessState == nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	})
	line, err := bufio.NewReader(out).ReadString('\n')
	if err != nil || !strings.HasPrefix(line, "PUBLIC_COMMIT_RENAMED ") {
		t.Fatalf("commit window: %q %v", line, err)
	}
	id := strings.TrimSpace(strings.TrimPrefix(line, "PUBLIC_COMMIT_RENAMED "))
	if err = cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = cmd.Wait()
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	view, err := s.GetMultipartCompletion(p04Owner, id)
	if err != nil || view.Outcome != "UNKNOWN" || view.ObjectID != "" {
		t.Fatalf("before reconcile: %+v %v", view, err)
	}
	if _, err = s.CompleteMultipart(context.Background(), p04Owner, id, []int{1}); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("fence admitted replay: %v", err)
	}
	journal, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || journal.Outcome != "COMMITTED" {
		t.Fatalf("original reconcile: %+v %v", journal, err)
	}
	view, err = s.GetMultipartCompletion(p04Owner, id)
	if err != nil || view.Outcome != "COMMITTED" || view.ObjectID == "" || view.ObjectID != journal.ObjectID {
		t.Fatalf("after reconcile: %+v journal=%+v %v", view, journal, err)
	}
	if len(s.state.Objects) != 1 {
		t.Fatalf("created %d objects", len(s.state.Objects))
	}
}
