package cloud

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"testing"
)

// Reflect performs the actual shallow value copy without a copylocks vet
// suppression. It is made before retirement and without concurrent access.
func publicCopyService(s *Service) *Service {
	copy := new(Service)
	reflect.ValueOf(copy).Elem().Set(reflect.ValueOf(s).Elem())
	return copy
}

func expectServiceIdentityPanic(t *testing.T, f func()) {
	t.Helper()
	defer func() {
		v := recover()
		err, ok := v.(error)
		if !ok || !errors.Is(err, ErrOriginalServiceIdentity) {
			t.Fatalf("identity panic: %v", v)
		}
	}()
	f()
}

func TestP04ServiceIdentityRejectsCopiedBorrow(t *testing.T) {
	original := p04Service(t)
	obj, err := original.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.txt", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	copy := publicCopyService(original)
	original.RetireStateCalls()
	before, err := os.ReadFile(original.cfg.StatePath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = copy.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFolder, Name: "PUBLIC"}); !errors.Is(err, ErrOriginalServiceIdentity) {
		t.Fatalf("copied write: %v", err)
	}
	if _, err = copy.Get(p04Owner, obj.ID); !errors.Is(err, ErrOriginalServiceIdentity) {
		t.Fatalf("copied read: %v", err)
	}
	if _, err = copy.ReconcileObjectCommit(context.Background()); !errors.Is(err, ErrOriginalServiceIdentity) {
		t.Fatalf("copied reconciliation: %v", err)
	}
	if _, _, err = copy.QuotaChecked(p04Owner, "cloud"); !errors.Is(err, ErrOriginalServiceIdentity) {
		t.Fatalf("copied quota: %v", err)
	}
	expectServiceIdentityPanic(t, func() { copy.Quota(p04Owner, "cloud") })
	if err = copy.JoinStateCalls(context.Background()); !errors.Is(err, ErrOriginalServiceIdentity) {
		t.Fatalf("copied join: %v", err)
	}
	if err = copy.JoinOwnedWorkers(context.Background()); !errors.Is(err, ErrOriginalServiceIdentity) {
		t.Fatalf("copied AI join: %v", err)
	}
	expectServiceIdentityPanic(t, copy.RetireStateCalls)
	expectServiceIdentityPanic(t, copy.RetireOwnedWorkers)
	expectServiceIdentityPanic(t, func() { NewServer(copy) })
	if err = copy.objectWriteFence(); !errors.Is(err, ErrOriginalServiceIdentity) {
		t.Fatalf("copied write fence: %v", err)
	}
	if health := copy.Health(); health["ok"] != false || health["error"] != ErrOriginalServiceIdentity.Error() {
		t.Fatalf("copied health: %#v", health)
	}
	if ready, checks := copy.Readiness(); ready || len(checks) != 1 {
		t.Fatalf("copied readiness: %#v", checks)
	} else if valid, ok := checks["serviceIdentity"]; !ok || valid {
		t.Fatalf("copied identity: %#v", checks)
	}
	w := httptest.NewRecorder()
	(&Server{service: copy}).quota(w, httptest.NewRequest(http.MethodGet, "/api/v1/quota", nil), Session{Account: p04Owner, Product: "cloud", Scopes: []string{"files.read"}})
	if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), ErrOriginalServiceIdentity.Error()) {
		t.Fatalf("copied HTTP quota: %d %s", w.Code, w.Body.String())
	}
	after, err := os.ReadFile(original.cfg.StatePath)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("copied service changed original state")
	}
	if err = original.JoinStateCalls(context.Background()); err != nil {
		t.Fatalf("original admission damaged: %v", err)
	}
}

func TestP04ServiceIdentityRejectsUninitialized(t *testing.T) {
	var s Service
	if _, err := s.Get(p04Owner, "PUBLIC"); !errors.Is(err, ErrOriginalServiceIdentity) {
		t.Fatalf("uninitialized service: %v", err)
	}
}

func TestP04ServiceIdentityAllPublicEntries(t *testing.T) {
	original := p04Service(t)
	copy := publicCopyService(original)
	value := reflect.ValueOf(copy)
	errorType := reflect.TypeOf((*error)(nil)).Elem()
	checked := 0
	for i := 0; i < value.NumMethod(); i++ {
		method := value.Type().Method(i)
		if method.Name == "RetireStateCalls" || method.Name == "RetireOwnedWorkers" || method.Name == "Quota" {
			continue
		}
		bound := value.Method(i)
		args := make([]reflect.Value, bound.Type().NumIn())
		for j := range args {
			args[j] = reflect.Zero(bound.Type().In(j))
		}
		result := bound.Call(args)
		checked++
		if len(result) > 0 && result[len(result)-1].Type().Implements(errorType) {
			if result[len(result)-1].IsNil() || !errors.Is(result[len(result)-1].Interface().(error), ErrOriginalServiceIdentity) {
				t.Errorf("%s did not return identity error", method.Name)
			}
			continue
		}
		switch method.Name {
		case "Health", "Liveness", "AIStatus":
			view := result[0].Interface().(map[string]any)
			if view["error"] != ErrOriginalServiceIdentity.Error() {
				t.Errorf("%s did not return identity detail", method.Name)
			}
		case "Readiness":
			checks := result[1].Interface().(map[string]bool)
			if identity, ok := checks["serviceIdentity"]; result[0].Bool() || !ok || identity {
				t.Errorf("%s did not return identity detail", method.Name)
			}
		default:
			t.Errorf("unhandled public Service method %s", method.Name)
		}
	}
	if checked < 2 {
		t.Fatal("public methods were not inspected")
	}
}
