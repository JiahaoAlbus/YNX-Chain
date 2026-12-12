package cloud

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"
)

type p04ChangingScanner struct{}

func (p04ChangingScanner) Scan(_ context.Context, _, _ string, content []byte) error {
	if len(content) > 0 {
		content[0] ^= 1
	}
	return nil
}

type p04RejectingScanner struct{ cause error }

func (s p04RejectingScanner) Scan(_ context.Context, _, _ string, content []byte) error {
	if len(content) > 0 {
		content[0] ^= 1
	}
	return s.cause
}

func TestP04ScannerCannotChangeSelectedFileBytes(t *testing.T) {
	t.Run("rejection-preserves-cause", func(t *testing.T) {
		s := p04Service(t)
		defer s.Close()
		cause := errors.New("PUBLIC original scanner rejection")
		s.cfg.Scanner = p04RejectingScanner{cause: cause}
		body := []byte("PUBLIC")
		if _, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.bin", Content: body}); !errors.Is(err, cause) {
			t.Fatal("scanner first cause changed", err)
		}
		if string(body) != "PUBLIC" || len(s.state.Objects) != 0 {
			t.Fatal("rejected scanner changed caller or state")
		}
	})
	t.Run("original-create", func(t *testing.T) {
		s := p04Service(t)
		defer s.Close()
		s.cfg.Scanner = p04ChangingScanner{}
		_, err := s.CreateObjectOnce(context.Background(), p04Owner, "PUBLIC_scanner_create_001", CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.bin", Content: []byte("PUBLIC")})
		if err == nil {
			t.Fatal("scanner changed and published original bytes")
		}
		if len(s.state.Objects) != 0 || len(s.state.ObjectOperations) != 0 {
			t.Fatal("scanner failure published state")
		}
	})
	t.Run("version", func(t *testing.T) {
		s := p04Service(t)
		defer s.Close()
		obj := p04File(t, s, p04Owner)
		s.cfg.Scanner = p04ChangingScanner{}
		body := []byte("PUBLIC later")
		binding := bindObjectBytes(body)
		if _, err := s.PutObjectVersion(context.Background(), p04Owner, obj.ID, 1, bytes.NewReader(body), &binding); err == nil {
			t.Fatal("scanner changed and published version bytes")
		}
		_, got, err := s.Content(p04Owner, obj.ID, 0)
		if err != nil || string(got) != "V1" {
			t.Fatal("scanner failure changed prior content", err)
		}
	})
}

type p04WaitScanner struct{ entered, release chan struct{} }

func (s *p04WaitScanner) Scan(_ context.Context, _, _ string, _ []byte) error {
	close(s.entered)
	<-s.release
	return nil
}

func TestP04CreateRetainsInputWhileScannerWaits(t *testing.T) {
	s := p04Service(t)
	defer s.Close()
	scanner := &p04WaitScanner{entered: make(chan struct{}), release: make(chan struct{})}
	s.cfg.Scanner = scanner
	var once sync.Once
	defer once.Do(func() { close(scanner.release) })
	input := []byte("PUBLIC original")
	result := make(chan struct {
		obj Object
		err error
	}, 1)
	go func() {
		obj, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.bin", Content: input})
		result <- struct {
			obj Object
			err error
		}{obj, err}
	}()
	select {
	case <-scanner.entered:
	case <-time.After(5 * time.Second):
		t.Fatal("scanner was not entered")
	}
	copy(input, []byte("CHANGED caller!"))
	once.Do(func() { close(scanner.release) })
	var created struct {
		obj Object
		err error
	}
	select {
	case created = <-result:
	case <-time.After(10 * time.Second):
		t.Fatal("create did not finish")
	}
	if created.err != nil {
		t.Fatal(created.err)
	}
	_, got, err := s.Content(p04Owner, created.obj.ID, 0)
	if err != nil || !bytes.Equal(got, []byte("PUBLIC original")) {
		t.Fatal("caller changed entered file", err)
	}
}

func TestP04ScannerMutationActualHTTPAndColdPositive(t *testing.T) {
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
	e := testWalletEnvelope(t, s, "cloud", "PUBLIC_SCANNER_HTTP", []string{"files.read", "files.write"})
	token, _, err := s.CreateSession(context.Background(), e)
	if err != nil {
		t.Fatal(err)
	}
	request := func(id string) *httptest.ResponseRecorder {
		body, _ := json.Marshal(CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.bin", Content: []byte("PUBLIC")})
		r := httptest.NewRequest(http.MethodPost, "/api/v1/objects", bytes.NewReader(body))
		r.Header.Set("Authorization", "Bearer "+token)
		r.Header.Set("Idempotency-Key", id)
		w := httptest.NewRecorder()
		server.Handler().ServeHTTP(w, r)
		return w
	}
	s.cfg.Scanner = p04ChangingScanner{}
	if w := request("PUBLIC_scanner_http_bad_001"); w.Code < 400 {
		t.Fatal("mutated original reported success", w.Code, w.Body.String())
	}
	if len(s.state.Objects) != 0 || len(s.state.ObjectOperations) != 0 {
		t.Fatal("rejected original published state")
	}
	s.cfg.Scanner = BoundedScanner{}
	w := request("PUBLIC_scanner_http_good_01")
	if w.Code != http.StatusCreated {
		t.Fatal("independent normal request failed", w.Code, w.Body.String())
	}
	var obj Object
	if err = json.Unmarshal(w.Body.Bytes(), &obj); err != nil {
		t.Fatal(err)
	}
	p04ClosePrivateHost(t, h)
	h = nil
	h, err = OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	s, _ = h.Service()
	_, body, err := s.Content(owner, obj.ID, 0)
	if err != nil || string(body) != "PUBLIC" {
		t.Fatal("normal original did not survive cold restart", err)
	}
}
