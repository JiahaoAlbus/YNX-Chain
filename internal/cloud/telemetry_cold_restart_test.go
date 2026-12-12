package cloud

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// The legacy telemetry location is indistinguishable from an arbitrarily
// named original snapshot to the deny-only legacy scanner. Preserve it.
func TestP04LegacyTelemetryIsColdRestartAmbiguity(t *testing.T) {
	dir := t.TempDir()
	statePath := filepath.Join(dir, "state.json")
	legacyPath := filepath.Join(dir, "telemetry.json")
	s, err := New(Config{StatePath: statePath, TelemetryPath: legacyPath})
	if err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	NewServer(s).Handler().ServeHTTP(w, httptest.NewRequest("GET", "/health", nil))
	if w.Code != 200 {
		t.Fatal(w.Code)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(legacyPath)
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]json.RawMessage
	if err = json.Unmarshal(before, &fields); err != nil || len(fields["schemaVersion"]) == 0 || len(fields["integrityHash"]) == 0 {
		t.Fatalf("not state-shaped telemetry: %v", err)
	}
	if _, err = loadTelemetry(legacyPath, time.Now()); err != nil {
		t.Fatal(err)
	}
	owner, err := acquireReadOnlyCloudDataOwner(dir)
	if err != nil {
		t.Fatal(err)
	}
	err = verifyLegacyStateAmbiguity(owner, filepath.Base(statePath))
	if closeErr := owner.Close(); closeErr != nil {
		t.Fatal(closeErr)
	}
	if !errors.Is(err, ErrOriginalStateAmbiguous) {
		t.Fatalf("legacy telemetry accepted: %v", err)
	}
	if s, err = New(Config{StatePath: statePath, TelemetryPath: legacyPath}); !errors.Is(err, ErrOriginalStateAmbiguous) {
		if s != nil {
			_ = s.Close()
		}
		t.Fatalf("legacy restart accepted: %v", err)
	}
	after, err := os.ReadFile(legacyPath)
	if err != nil || string(after) != string(before) {
		t.Fatalf("legacy telemetry changed: %v", err)
	}
}

func TestP04OwnedTelemetryPreservesUnclassifiedLegacyFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "state.json")
	s, err := New(Config{StatePath: path, WalletVerifier: acceptWallet{}})
	if err != nil {
		t.Fatal(err)
	}
	token, _, err := s.CreateSession(context.Background(), testWalletEnvelope(t, s, "cloud", "PUBLIC_LEGACY_TELEMETRY", []string{"audit.read"}))
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	stateBefore, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	legacy := filepath.Join(dir, "telemetry.json")
	before := []byte("PUBLIC incomplete legacy telemetry")
	if err = os.WriteFile(legacy, before, 0600); err != nil {
		t.Fatal(err)
	}
	s, err = New(Config{StatePath: path, WalletVerifier: acceptWallet{}})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	server := NewServer(s)
	if server.telemetryOK {
		t.Fatal("unclassified legacy telemetry was silently abandoned")
	}
	ready := httptest.NewRequest("GET", "/api/v1/ready", nil)
	ready.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	server.Handler().ServeHTTP(w, ready)
	if w.Code != 503 {
		t.Fatalf("ambiguous telemetry readiness: %d", w.Code)
	}
	server.Handler().ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/health", nil))
	after, err := os.ReadFile(legacy)
	if err != nil || !bytes.Equal(after, before) {
		t.Fatalf("legacy telemetry changed: %v", err)
	}
	stateAfter, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(stateAfter, stateBefore) {
		t.Fatalf("original state changed: %v", err)
	}
	if _, err = os.Lstat(filepath.Join(dir, ownedTelemetryDir)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("new telemetry namespace claimed: %v", err)
	}
}

func TestP04OwnedTelemetryPreservesLateLegacyFile(t *testing.T) {
	dir := t.TempDir()
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json")})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	server := NewServer(s)
	server.Handler().ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/health", nil))
	if !server.telemetryOK {
		t.Fatal("initial telemetry unavailable")
	}
	current := filepath.Join(dir, ownedTelemetryDir, ownedTelemetryFile)
	before, err := os.ReadFile(current)
	if err != nil {
		t.Fatal(err)
	}
	legacy := filepath.Join(dir, "telemetry.json")
	original := []byte("PUBLIC unclassified late original")
	if err = os.WriteFile(legacy, original, 0600); err != nil {
		t.Fatal(err)
	}
	server.Handler().ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/health", nil))
	if server.telemetryOK {
		t.Fatal("late legacy original was silently ignored")
	}
	after, err := os.ReadFile(current)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatalf("telemetry overwritten: %v", err)
	}
	after, err = os.ReadFile(legacy)
	if err != nil || !bytes.Equal(original, after) {
		t.Fatalf("legacy original overwritten: %v", err)
	}
}

func TestP04OwnedTelemetryColdRestart(t *testing.T) {
	for _, name := range []string{"state.json", "telemetry.json", "arbitrary.original", ownedTelemetryDir} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, name)
			s, err := New(Config{StatePath: path})
			if err != nil {
				t.Fatal(err)
			}
			server := NewServer(s)
			w := httptest.NewRecorder()
			server.Handler().ServeHTTP(w, httptest.NewRequest("GET", "/health", nil))
			if w.Code != 200 || !server.telemetryOK {
				t.Fatalf("first request: %d telemetry=%v", w.Code, server.telemetryOK)
			}
			if err = s.Close(); err != nil {
				t.Fatal(err)
			}
			s, err = New(Config{StatePath: path})
			if err != nil {
				t.Fatal(err)
			}
			defer s.Close()
			server = NewServer(s)
			if !server.telemetryOK || server.telemetry.Routes["GET /health"].Requests != 1 {
				t.Fatalf("original telemetry not restored: %v", server.telemetryOK)
			}
		})
	}
}

func TestP04OwnedTelemetryPreservesForeignDirectory(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "state.json")
	s, err := New(Config{StatePath: path})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	foreign := filepath.Join(dir, ownedTelemetryDir)
	if err = os.Mkdir(foreign, 0700); err != nil {
		t.Fatal(err)
	}
	data := []byte("PUBLIC preexisting original")
	if err = os.WriteFile(filepath.Join(foreign, ownedTelemetryFile), data, 0600); err != nil {
		t.Fatal(err)
	}
	server := NewServer(s)
	if server.telemetryOK {
		t.Fatal("unmarked directory accepted")
	}
	w := httptest.NewRecorder()
	server.Handler().ServeHTTP(w, httptest.NewRequest("GET", "/health", nil))
	after, err := os.ReadFile(filepath.Join(foreign, ownedTelemetryFile))
	if err != nil || !bytes.Equal(after, data) {
		t.Fatalf("foreign original changed: %v", err)
	}
	if _, err = os.Lstat(filepath.Join(foreign, ownedTelemetryMarker)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("foreign directory claimed: %v", err)
	}
}

func TestP04OwnedTelemetryMissingStateIsAmbiguous(t *testing.T) {
	for _, name := range []string{"state.json", ownedTelemetryDir} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			if err := os.Mkdir(filepath.Join(dir, ownedTelemetryDirFor(name)), 0700); err != nil {
				t.Fatal(err)
			}
			s, err := New(Config{StatePath: filepath.Join(dir, name)})
			if s != nil {
				_ = s.Close()
			}
			if !errors.Is(err, ErrOriginalStateAmbiguous) {
				t.Fatalf("missing original initialized: %v", err)
			}
		})
	}
}

func TestP04OwnedTelemetryRejectsSymlinkAndLegacyMarkerCollision(t *testing.T) {
	t.Run("symlink namespace", func(t *testing.T) {
		dir := t.TempDir()
		s, err := New(Config{StatePath: filepath.Join(dir, "state.json")})
		if err != nil {
			t.Fatal(err)
		}
		defer s.Close()
		foreign := t.TempDir()
		data := []byte("PUBLIC unrelated content")
		if err = os.WriteFile(filepath.Join(foreign, ownedTelemetryFile), data, 0600); err != nil {
			t.Fatal(err)
		}
		if err = os.Symlink(foreign, filepath.Join(dir, ownedTelemetryDir)); err != nil {
			t.Fatal(err)
		}
		server := NewServer(s)
		if server.telemetryOK {
			t.Fatal("symlink namespace accepted")
		}
		server.Handler().ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/health", nil))
		after, err := os.ReadFile(filepath.Join(foreign, ownedTelemetryFile))
		if err != nil || !bytes.Equal(after, data) {
			t.Fatalf("symlink target changed: %v", err)
		}
	})
	t.Run("restored marker does not classify legacy file", func(t *testing.T) {
		dir := t.TempDir()
		path := filepath.Join(dir, "state.json")
		s, err := New(Config{StatePath: path})
		if err != nil {
			t.Fatal(err)
		}
		if err = s.Close(); err != nil {
			t.Fatal(err)
		}
		marker, err := json.Marshal(restoredStateSelection{Version: 1, StateFile: "state.json"})
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(dir, restoredStateSelectionFile), marker, 0600); err != nil {
			t.Fatal(err)
		}
		legacy := filepath.Join(dir, ownedTelemetryFile)
		data := []byte("PUBLIC unclassified legacy data")
		if err = os.WriteFile(legacy, data, 0600); err != nil {
			t.Fatal(err)
		}
		s, err = New(Config{StatePath: path})
		if s != nil {
			_ = s.Close()
		}
		if !errors.Is(err, ErrOriginalStateAmbiguous) {
			t.Fatalf("legacy source guessed: %v", err)
		}
		after, err := os.ReadFile(legacy)
		if err != nil || !bytes.Equal(after, data) {
			t.Fatalf("legacy original changed: %v", err)
		}
	})
}

func TestP04OwnedTelemetryCloseDrainsAdmittedWrite(t *testing.T) {
	s, err := New(Config{StatePath: filepath.Join(t.TempDir(), "state.json")})
	if err != nil {
		t.Fatal(err)
	}
	if !NewServer(s).telemetryOK {
		t.Fatal("telemetry unavailable")
	}
	start := make(chan struct{})
	done := make(chan error, 1)
	go func() {
		<-start
		state := newTelemetryState(time.Now())
		done <- s.saveOwnedTelemetry(&state)
	}()
	close(start)
	err = s.Close()
	if err != nil && !errors.Is(err, ErrOriginalPrivateHostChildrenRetained) {
		t.Fatal(err)
	}
	writeErr := <-done
	if writeErr != nil && !errors.Is(writeErr, ErrOriginalPrivateHostUnavailable) {
		t.Fatal(writeErr)
	}
	if err = s.JoinStateCalls(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestP04OwnedTelemetryRejectsOtherOriginalSameName(t *testing.T) {
	first := t.TempDir()
	s, err := New(Config{StatePath: filepath.Join(first, "state.json")})
	if err != nil {
		t.Fatal(err)
	}
	server := NewServer(s)
	server.Handler().ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/health", nil))
	if !server.telemetryOK {
		t.Fatal("source telemetry unavailable")
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	second := t.TempDir()
	s, err = New(Config{StatePath: filepath.Join(second, "state.json")})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if err = os.Mkdir(filepath.Join(second, ownedTelemetryDir), 0700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{ownedTelemetryMarker, ownedTelemetryFile} {
		body, readErr := os.ReadFile(filepath.Join(first, ownedTelemetryDir, name))
		if readErr != nil {
			t.Fatal(readErr)
		}
		if err = os.WriteFile(filepath.Join(second, ownedTelemetryDir, name), body, 0600); err != nil {
			t.Fatal(err)
		}
	}
	server = NewServer(s)
	if server.telemetryOK {
		t.Fatal("accepted telemetry from another original with the same state filename")
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	backup := filepath.Join(t.TempDir(), "backup")
	if _, err = CreateRecoveryBackup(second, backup, "PUBLIC", time.Now()); !errors.Is(err, ErrOriginalStateAmbiguous) {
		t.Fatalf("foreign telemetry backup source accepted: %v", err)
	}
	if _, err = os.Lstat(backup); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("backup destination created for ambiguous source: %v", err)
	}
}

func TestP04OwnedTelemetryVerifiedBackupRestore(t *testing.T) {
	root := t.TempDir()
	live := filepath.Join(root, "live")
	backup := filepath.Join(root, "backup")
	restored := filepath.Join(root, "restored")
	s, err := New(Config{StatePath: filepath.Join(live, "state.json")})
	if err != nil {
		t.Fatal(err)
	}
	server := NewServer(s)
	server.Handler().ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/health", nil))
	if !server.telemetryOK {
		t.Fatal("source telemetry unavailable")
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err = CreateRecoveryBackup(live, backup, "PUBLIC", time.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err = RestoreRecoveryBackup(backup, restored); err != nil {
		t.Fatal(err)
	}
	s, err = New(Config{StatePath: filepath.Join(restored, "state.json")})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	server = NewServer(s)
	if !server.telemetryOK || server.telemetry.Routes["GET /health"].Requests != 1 {
		t.Fatal("verified restored telemetry unavailable")
	}
}

func TestP04OwnedTelemetryReservedStateNameBackupRestore(t *testing.T) {
	root := t.TempDir()
	live, backup, restored := filepath.Join(root, "live"), filepath.Join(root, "backup"), filepath.Join(root, "restored")
	name := ownedTelemetryDir
	s, err := New(Config{StatePath: filepath.Join(live, name)})
	if err != nil {
		t.Fatal(err)
	}
	server := NewServer(s)
	server.Handler().ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/health", nil))
	if !server.telemetryOK {
		t.Fatal("alternative telemetry namespace unavailable")
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(filepath.Join(live, name))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = CreateRecoveryBackup(live, backup, "PUBLIC", time.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err = RestoreRecoveryBackupWithStateFile(backup, restored, name); err != nil {
		t.Fatal(err)
	}
	after, err := os.ReadFile(filepath.Join(restored, name))
	if err != nil || !bytes.Equal(before, after) {
		t.Fatalf("restored original changed: %v", err)
	}
	s, err = New(Config{StatePath: filepath.Join(restored, name), RequireExistingState: true})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	server = NewServer(s)
	if !server.telemetryOK || server.telemetry.Routes["GET /health"].Requests != 1 {
		t.Fatal("restored alternative namespace unavailable")
	}
}
