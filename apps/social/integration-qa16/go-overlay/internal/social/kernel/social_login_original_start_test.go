//go:build linux || darwin

package kernel

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

// PUBLIC seal fixture only; never an enrolled backend/publisher/Source key.
func r160Store(t *testing.T) (*SocialLoginTransactions, string, string) {
	t.Helper()
	parent := t.TempDir()
	if err := os.Chmod(parent, 0700); err != nil {
		t.Fatal(err)
	}
	key := filepath.Join(parent, "PUBLIC_SEAL")
	if err := os.WriteFile(key, bytes.Repeat([]byte{0x42}, 32), 0600); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(parent, "sealed")
	if err := ProvisionSocialLoginTransactions(dir, key); err != nil {
		t.Fatal(err)
	}
	s, err := OpenSocialLoginTransactions(dir, key)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s, dir, key
}
func r160Key(v byte) string { return base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{v}, 32)) }
func r160Begin(t *testing.T, s *SocialLoginTransactions, key string) SocialLoginStart {
	t.Helper()
	v, e := s.BeginOriginal(context.Background(), SocialLoginIntentA, key)
	if e != nil {
		t.Fatal(e)
	}
	return v
}
func r160Equal(t *testing.T, a, b SocialLoginStart) {
	t.Helper()
	if a.TransactionID() != b.TransactionID() || a.CookieBinding() != b.CookieBinding() || a.AuthorizeURL() != b.AuthorizeURL() || a.View() != b.View() {
		t.Fatal("original start changed")
	}
}
func r160File(t *testing.T, s *SocialLoginTransactions) []byte {
	t.Helper()
	b, e := os.ReadFile(filepath.Join(s.directoryPath, s.profile.file()))
	if e != nil {
		t.Fatal(e)
	}
	return b
}

func TestR160StartExactReadOnlyAndRealReopen(t *testing.T) {
	s, dir, seal := r160Store(t)
	key := r160Key(1)
	first := r160Begin(t, s, key)
	before := r160File(t, s)
	events := s.events
	observed, e := s.ObserveOriginalStart(context.Background(), key)
	if e != nil {
		t.Fatal(e)
	}
	r160Equal(t, first, observed)
	if s.events != events || !bytes.Equal(before, r160File(t, s)) {
		t.Fatal("observe wrote sealed store")
	}
	if bytes.Contains(before, []byte(key)) || bytes.Contains(before, []byte(first.CookieBinding())) {
		t.Fatal("plaintext secret in sealed file")
	}
	if e = s.Close(); e != nil {
		t.Fatal(e)
	}
	s, e = OpenSocialLoginTransactions(dir, seal)
	if e != nil {
		t.Fatal(e)
	}
	defer s.Close()
	again, e := s.ObserveOriginalStart(context.Background(), key)
	if e != nil {
		t.Fatal(e)
	}
	r160Equal(t, first, again)
	if len(s.records) != 1 || s.events != events || !bytes.Equal(before, r160File(t, s)) {
		t.Fatal("reopen regenerated/persisted attempt")
	}
}
func TestR160DuplicateBeginConflictNeverOverwrites(t *testing.T) {
	s, _, _ := r160Store(t)
	key := r160Key(2)
	first := r160Begin(t, s, key)
	before := r160File(t, s)
	for _, intent := range []SocialLoginIntent{SocialLoginIntentA, SocialLoginIntentB} {
		if _, e := s.BeginOriginal(context.Background(), intent, key); !errors.Is(e, ErrSocialLoginConflict) {
			t.Fatal("duplicate begin accepted", e)
		}
	}
	again, e := s.ObserveOriginalStart(context.Background(), key)
	if e != nil {
		t.Fatal(e)
	}
	r160Equal(t, first, again)
	if len(s.records) != 1 || !bytes.Equal(before, r160File(t, s)) {
		t.Fatal("duplicate mutated original")
	}
}
func TestR160MissingWrongMalformedAndLegacyKey(t *testing.T) {
	s, _, _ := r160Store(t)
	legacy, e := s.Begin(context.Background(), SocialLoginIntentA)
	if e != nil {
		t.Fatal(e)
	}
	before := r160File(t, s)
	for _, key := range []string{r160Key(3), legacy.CookieBinding(), legacy.TransactionID()} {
		v, e := s.ObserveOriginalStart(context.Background(), key)
		if !errors.Is(e, ErrSocialLoginUnknown) || v.AuthorizeURL() != "" {
			t.Fatal("missing/legacy inferred not-sent or recovered", e)
		}
	}
	for _, key := range []string{"", r160Key(4) + "=", "../key", " " + r160Key(4)} {
		if _, e := s.BeginOriginal(context.Background(), SocialLoginIntentA, key); !errors.Is(e, ErrSocialLoginInvalid) {
			t.Fatal(e)
		}
		if _, e := s.ObserveOriginalStart(context.Background(), key); !errors.Is(e, ErrSocialLoginInvalid) {
			t.Fatal(e)
		}
	}
	if !bytes.Equal(before, r160File(t, s)) || len(s.records) != 1 {
		t.Fatal("lookup created legacy mapping")
	}
}
func TestR160ExpiredAndFinalClockFence(t *testing.T) {
	for _, late := range []bool{false, true} {
		t.Run(map[bool]string{false: "expired", true: "final-clock"}[late], func(t *testing.T) {
			s, _, _ := r160Store(t)
			key := r160Key(5)
			first := r160Begin(t, s, key)
			r := s.records[first.TransactionID()]
			calls := 0
			s.now = func() time.Time {
				calls++
				if !late || calls > 1 {
					return time.UnixMilli(r.Deadline)
				}
				return time.UnixMilli(r.Deadline - 1)
			}
			v, e := s.ObserveOriginalStart(context.Background(), key)
			if !errors.Is(e, ErrSocialLoginExpired) || v.AuthorizeURL() != "" {
				t.Fatal("expired URL escaped", e)
			}
		})
	}
}
func TestR160ProgressAndCancellationNeverReissueAuthorize(t *testing.T) {
	for _, cancel := range []bool{false, true} {
		t.Run(map[bool]string{false: "code-bound", true: "cancelled"}[cancel], func(t *testing.T) {
			s, _, _ := r160Store(t)
			key := r160Key(6)
			first := r160Begin(t, s, key)
			if cancel {
				if e := s.Cancel(context.Background(), first.TransactionID(), first.CookieBinding()); e != nil {
					t.Fatal(e)
				}
			} else {
				u, _ := url.Parse(first.AuthorizeURL())
				callback := SocialLoginRedirect + "?" + url.Values{"state": {u.Query().Get("state")}, "code": {r160Key(7)}}.Encode()
				if _, e := s.BindCallback(context.Background(), first.TransactionID(), first.CookieBinding(), callback); e != nil {
					t.Fatal(e)
				}
			}
			before := r160File(t, s)
			v, e := s.ObserveOriginalStart(context.Background(), key)
			if e == nil || v.AuthorizeURL() != "" {
				t.Fatal("progress rewound")
			}
			if !bytes.Equal(before, r160File(t, s)) {
				t.Fatal("observe appended event")
			}
		})
	}
}
func TestR160RecordHashProfileAndUniquenessSealedValidation(t *testing.T) {
	s, _, _ := r160Store(t)
	first := r160Begin(t, s, r160Key(8))
	r := s.records[first.TransactionID()]
	next := r
	next.Version++
	next.Phase = SocialLoginCancelled
	next.OriginalStartKeyHash = socialLoginHash(r160Key(9))
	if s.validNext(next) {
		t.Fatal("rebound original key")
	}
	duplicate := r
	duplicate.ID = r160Key(10)
	if s.validNext(duplicate) {
		t.Fatal("duplicate sealed index")
	}
	bad := duplicate
	bad.OriginalStartKeyHash = "UPPERCASE"
	if s.validNext(bad) {
		t.Fatal("invalid sealed hash")
	}
	bad = duplicate
	bad.OriginalStartKeyHash = socialLoginHash(r160Key(10))
	bad.ProfileBinding = "foreign-realm"
	if s.validNext(bad) {
		t.Fatal("wrong profile")
	}
	// An old Source88 row cannot acquire a new key in a later event.
	legacy, e := s.Begin(context.Background(), SocialLoginIntentB)
	if e != nil {
		t.Fatal(e)
	}
	changed := s.records[legacy.TransactionID()]
	changed.Version++
	changed.Phase = SocialLoginCancelled
	changed.OriginalStartKeyHash = socialLoginHash(r160Key(11))
	if s.validNext(changed) {
		t.Fatal("legacy association invented")
	}
}
func TestR160UncertainAppendAndCrashPartialFailClosed(t *testing.T) {
	for _, partial := range []bool{false, true} {
		t.Run(map[bool]string{false: "zero-write", true: "partial-frame"}[partial], func(t *testing.T) {
			s, dir, seal := r160Store(t)
			appendOriginal := s.appendBytes
			s.appendBytes = func(b []byte) (int, error) {
				if partial {
					n, _ := appendOriginal(b[:len(b)/2])
					return n, io.ErrUnexpectedEOF
				}
				return 0, io.ErrShortWrite
			}
			key := r160Key(12)
			v, e := s.BeginOriginal(context.Background(), SocialLoginIntentA, key)
			if !errors.Is(e, ErrSocialLoginUnknown) || v.AuthorizeURL() != "" {
				t.Fatal("uncertain write not retained", e)
			}
			if _, e = s.ObserveOriginalStart(context.Background(), key); !errors.Is(e, ErrSocialLoginUnknown) {
				t.Fatal("poisoned store repaired", e)
			}
			_ = s.Close()
			reopened, e := OpenSocialLoginTransactions(dir, seal)
			if partial {
				if e == nil {
					_ = reopened.Close()
					t.Fatal("truncated sealed history admitted")
				}
				return
			}
			if e != nil {
				t.Fatal(e)
			}
			defer reopened.Close()
			if _, e = reopened.ObserveOriginalStart(context.Background(), key); !errors.Is(e, ErrSocialLoginUnknown) {
				t.Fatal("missing after reopen inferred safe retry", e)
			}
		})
	}
}
func TestR160ConcurrentSameKeyOneDurableBegin(t *testing.T) {
	s, _, _ := r160Store(t)
	key := r160Key(13)
	var wg sync.WaitGroup
	results := make(chan error, 8)
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, e := s.BeginOriginal(context.Background(), SocialLoginIntentA, key)
			results <- e
		}()
	}
	wg.Wait()
	close(results)
	success, conflict := 0, 0
	for e := range results {
		if e == nil {
			success++
		} else if errors.Is(e, ErrSocialLoginConflict) {
			conflict++
		} else {
			t.Fatal(e)
		}
	}
	if success != 1 || conflict != 7 || s.events != 1 || len(s.records) != 1 {
		t.Fatal("concurrent duplicate", success, conflict)
	}
}

func TestR160FullAppendUnknownReopenRecoversOnlyOriginal(t *testing.T) {
	s, dir, seal := r160Store(t)
	key := r160Key(16)
	s.syncFile = func() error { return io.ErrClosedPipe }
	partial, err := s.BeginOriginal(context.Background(), SocialLoginIntentA, key)
	if !errors.Is(err, ErrSocialLoginUnknown) || partial.AuthorizeURL() != "" || partial.TransactionID() == "" {
		t.Fatal("lost original partial", err)
	}
	if _, err = s.ObserveOriginalStart(context.Background(), key); !errors.Is(err, ErrSocialLoginUnknown) {
		t.Fatal("latched unknown repaired", err)
	}
	_ = s.Close()
	reopened, err := OpenSocialLoginTransactions(dir, seal)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	original, err := reopened.ObserveOriginalStart(context.Background(), key)
	if err != nil || original.TransactionID() != partial.TransactionID() || original.CookieBinding() != partial.CookieBinding() || original.AuthorizeURL() == "" {
		t.Fatal("did not recover exact sealed original", err)
	}
	before := r160File(t, reopened)
	if _, err = reopened.BeginOriginal(context.Background(), SocialLoginIntentA, key); !errors.Is(err, ErrSocialLoginConflict) {
		t.Fatal("unknown key replayed", err)
	}
	if !bytes.Equal(before, r160File(t, reopened)) || len(reopened.records) != 1 {
		t.Fatal("rewrote original")
	}
}

func TestR160WrongRealmReopenAndNilContextRefuse(t *testing.T) {
	s, dir, key := r160Store(t)
	r160Begin(t, s, r160Key(17))
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	foreign, err := openSocialLoginTransactionsBoundProfile(dir, key, socialLoginProduction, "foreign-registration")
	if err == nil {
		_ = foreign.Close()
		t.Fatal("foreign realm admitted sealed history")
	}
	reopened, err := OpenSocialLoginTransactions(dir, key)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if _, err = reopened.BeginOriginal(nil, SocialLoginIntentA, r160Key(18)); !errors.Is(err, ErrSocialLoginUnavailable) {
		t.Fatal(err)
	}
	if _, err = reopened.ObserveOriginalStart(nil, r160Key(17)); !errors.Is(err, ErrSocialLoginUnavailable) {
		t.Fatal(err)
	}
}

type r160Signer struct{}

func (r160Signer) SignSocialLoginFamilyRequest(context.Context, SocialLoginRedemption) (string, error) {
	panic("PUBLIC tripwire: START observation must not sign")
}
func TestR160ConsumerReadOnlyNoOwnerCreationAndClosedOwnerFence(t *testing.T) {
	s, dir, seal := r160Store(t)
	key := r160Key(14)
	first := r160Begin(t, s, key)
	if e := s.Close(); e != nil {
		t.Fatal(e)
	}
	s, e := OpenSocialLoginTransactions(dir, seal)
	if e != nil {
		t.Fatal(e)
	}
	defer s.Close()
	transport := NewSocialLoginFamilyTransport(r160Signer{})
	defer transport.CloseIdleConnections()
	c, e := NewSocialLoginConsumer(s, transport)
	if e != nil {
		t.Fatal(e)
	}
	defer c.CloseAdmission(context.Background())
	before := r160File(t, s)
	observed, e := c.ObserveOriginalStart(context.Background(), key)
	if e != nil {
		t.Fatal(e)
	}
	r160Equal(t, first, observed)
	if len(c.owners) != 0 || !bytes.Equal(before, r160File(t, s)) {
		t.Fatal("read created owner or event")
	}
	owner, e := c.owner(context.Background(), first.TransactionID(), first.CookieBinding())
	if e != nil {
		t.Fatal(e)
	}
	owner.mu.Lock()
	owner.closed = true
	owner.mu.Unlock()
	refused, e := c.ObserveOriginalStart(context.Background(), key)
	if !errors.Is(e, ErrSocialLoginClosed) || refused.AuthorizeURL() != "" {
		t.Fatal("retained closed owner bypass", e)
	}
}
func TestR160ConsumerBeginOriginalUsesSameCustody(t *testing.T) {
	s, _, _ := r160Store(t)
	transport := NewSocialLoginFamilyTransport(r160Signer{})
	defer transport.CloseIdleConnections()
	c, e := NewSocialLoginConsumer(s, transport)
	if e != nil {
		t.Fatal(e)
	}
	defer c.CloseAdmission(context.Background())
	key := r160Key(15)
	first, e := c.BeginOriginal(context.Background(), SocialLoginIntentA, key)
	if e != nil {
		t.Fatal(e)
	}
	events := s.events
	if _, e = c.BeginOriginal(context.Background(), SocialLoginIntentA, key); !errors.Is(e, ErrSocialLoginConflict) {
		t.Fatal(e)
	}
	observed, e := c.ObserveOriginalStart(context.Background(), key)
	if e != nil {
		t.Fatal(e)
	}
	r160Equal(t, first, observed)
	if len(c.owners) != 1 || s.events != events {
		t.Fatal("new owner or record")
	}
}
