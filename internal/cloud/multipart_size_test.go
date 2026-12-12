package cloud

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestP04MultipartLargerThanSingleUpload(t *testing.T) {
	s := p04Service(t)
	t.Cleanup(func() { _ = s.Close() })
	body := bytes.Repeat([]byte("P"), MaxUploadBytes+1)
	u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "public.bin"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	for i, part := range [][]byte{body[:MaxUploadBytes], body[MaxUploadBytes:]} {
		if _, err := s.PutMultipartPart(context.Background(), p04Owner, u.ID, i+1, part, hashBytes(part)); err != nil {
			t.Fatal(err)
		}
	}
	obj, err := s.CompleteMultipart(context.Background(), p04Owner, u.ID, []int{1, 2})
	if err != nil {
		t.Fatalf("multipart completion: %v", err)
	}
	_, got, err := s.Content(p04Owner, obj.ID, 0)
	if err != nil || !bytes.Equal(got, body) {
		t.Fatalf("multipart content: %v bytes=%d", err, len(got))
	}
}

func TestP04MultipartLargerStillScanned(t *testing.T) {
	body := bytes.Repeat([]byte("P"), MaxUploadBytes+1)
	if err := (BoundedScanner{}).Scan(context.Background(), "public.bin", "application/octet-stream", body); err == nil {
		t.Fatal("ordinary upload exceeded its original limit")
	}
	copy(body[MaxUploadBytes-64:], []byte("EICAR-STANDARD-ANTIVIRUS-TEST-FILE"))
	ctx := context.WithValue(context.Background(), multipartCompletionContextKey{}, "PUBLIC_upload")
	if err := (BoundedScanner{}).Scan(ctx, "public.bin", "application/octet-stream", body); err == nil {
		t.Fatal("multipart scanner admitted test malware")
	}
}

func TestP04MultipartRemoteReadBoundAndIntegrity(t *testing.T) {
	body := bytes.Repeat([]byte("P"), MaxUploadBytes+1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write(body) }))
	defer server.Close()
	store := RemoteObjectStore{BaseURL: server.URL, Token: "PUBLIC-test-only"}
	got, err := store.Get(context.Background(), "PUBLIC-ref", hashBytes(body))
	if err != nil || !bytes.Equal(got, body) {
		t.Fatalf("remote multipart read: %v bytes=%d", err, len(got))
	}
	if _, err = store.Get(context.Background(), "PUBLIC-ref", hashBytes([]byte("different"))); err == nil {
		t.Fatal("remote integrity mismatch accepted")
	}
}
