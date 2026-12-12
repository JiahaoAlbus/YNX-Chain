package cloud

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

type p04RuntimeObservedBody struct {
	io.ReadCloser
	closed bool
}

func (b *p04RuntimeObservedBody) Close() error { b.closed = true; return b.ReadCloser.Close() }

type p04InvalidRuntimeResponseExecutor struct {
	*publicIDERuntimeExecutor
	mode string
	body *p04RuntimeObservedBody
}

func (e *p04InvalidRuntimeResponseExecutor) RoundTripProject(ctx context.Context, op IDEDeploymentOperation, r *http.Request) (*http.Response, error) {
	response, err := e.publicIDERuntimeExecutor.RoundTripProject(ctx, op, r)
	if err != nil {
		return response, err
	}
	e.body = &p04RuntimeObservedBody{ReadCloser: response.Body}
	response.Body = e.body
	if e.mode == "transport-error" {
		return response, errors.New("PUBLIC response plus transport error")
	}
	response.StatusCode = 199
	return response, nil
}

func TestIDEDeploymentRuntimeRejectedResponseBodyIsClosed(t *testing.T) {
	for _, mode := range []string{"bad-status", "transport-error"} {
		t.Run(mode, func(t *testing.T) {
			s, _, executor, h, host := publicIDERuntimeFixture(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("PUBLIC_REJECTED_BODY")) }))
			original := &p04InvalidRuntimeResponseExecutor{publicIDERuntimeExecutor: executor, mode: mode}
			s.ideDeployments.executor = original
			out := httptest.NewRecorder()
			h.ServeHTTP(out, httptest.NewRequest("GET", "https://"+host+"/", nil))
			if out.Code != 502 || original.body == nil || !original.body.closed || strings.Contains(out.Body.String(), "PUBLIC_REJECTED_BODY") {
				t.Fatal("rejected response retained a transport body or leaked content", out.Code)
			}
		})
	}
}

func TestIDEDeploymentRuntimeFencePreservesPOSTWithEmptyLog(t *testing.T) {
	s, a, _, h, host := publicIDERuntimeFixture(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		if err != nil {
			t.Error(err)
		}
		w.Write(append([]byte("PUBLIC_POST:"), body...))
	}))
	file := s.ideDeployments.journal.file(a.principal, "request_original_123456")
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	var record ideDeploymentRecord
	if err = json.Unmarshal(raw, &record); err != nil {
		t.Fatal(err)
	}
	record.Operation.Logs = []IDEDeploymentLog{}
	raw, err = json.Marshal(record)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(file, raw, 0600); err != nil {
		t.Fatal(err)
	}
	out := httptest.NewRecorder()
	h.ServeHTTP(out, httptest.NewRequest("POST", "https://"+host+"/submit", strings.NewReader("PUBLIC_BODY")))
	if out.Code != 200 || out.Body.String() != "PUBLIC_POST:PUBLIC_BODY" {
		t.Fatal("normal runtime request changed", out.Code, out.Body.String())
	}
}

type p04LateRuntimeExecutor struct {
	*publicIDERuntimeExecutor
	during func()
}

func (e *p04LateRuntimeExecutor) RoundTripProject(ctx context.Context, op IDEDeploymentOperation, r *http.Request) (*http.Response, error) {
	response, err := e.publicIDERuntimeExecutor.RoundTripProject(ctx, op, r)
	if err == nil {
		e.during()
	}
	return response, err
}

func TestIDEDeploymentRuntimeLateResponseFence(t *testing.T) {
	for _, mode := range []string{"stopped", "instance", "artifact", "resource", "record-removed", "request-header", "request-target", "origin"} {
		t.Run(mode, func(t *testing.T) {
			s, authority, executor, h, host := publicIDERuntimeFixture(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Write([]byte("PUBLIC_STALE_RUNTIME_ARTIFACT_MUST_NOT_ESCAPE"))
			}))
			original := httptest.NewRequest("GET", "https://"+host+"/app?selected=1", nil)
			s.ideDeployments.executor = &p04LateRuntimeExecutor{executor, func() {
				switch mode {
				case "request-header":
					original.Header.Set("X-Public-Identity", "replacement")
				case "request-target":
					original.RequestURI += "&changed=1"
				case "origin":
					executor.origin = "https://replacement.other-runtime.test"
				default:
					file := s.ideDeployments.journal.file(authority.principal, "request_original_123456")
					if mode == "record-removed" {
						if err := os.Remove(file); err != nil {
							t.Fatal(err)
						}
						return
					}
					raw, err := os.ReadFile(file)
					if err != nil {
						t.Fatal(err)
					}
					var record ideDeploymentRecord
					if err = json.Unmarshal(raw, &record); err != nil {
						t.Fatal(err)
					}
					switch mode {
					case "stopped":
						record.Operation.State = "completed"
					case "instance":
						record.Operation.DeploymentID = "PUBLIC_NEW_INSTANCE"
					case "artifact":
						record.Operation.ManifestSHA256 = strings.Repeat("f", 64)
					case "resource":
						record.Operation.ResourceID = "PUBLIC_NEW_RESOURCE"
					}
					raw, err = json.Marshal(record)
					if err != nil {
						t.Fatal(err)
					}
					if err = os.WriteFile(file, raw, 0600); err != nil {
						t.Fatal(err)
					}
				}
			}}
			out := httptest.NewRecorder()
			h.ServeHTTP(out, original)
			if out.Code != 403 || strings.Contains(out.Body.String(), "PUBLIC_STALE_RUNTIME_ARTIFACT") {
				t.Fatalf("late runtime response escaped: %d %s", out.Code, out.Body.String())
			}
			if executor.roundTrips != 1 || executor.applies != 1 {
				t.Fatal("response rejection replayed deployment or request")
			}
		})
	}
}
