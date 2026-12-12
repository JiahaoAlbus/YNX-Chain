//go:build linux || darwin

package kernel

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func newRotationFixture(t *testing.T) (string, string, string, string) {
	t.Helper()
	p := t.TempDir()
	if err := os.Chmod(p, 0700); err != nil {
		t.Fatal(err)
	}
	dir, seal := filepath.Join(p, "m1qa-login-v1"), filepath.Join(p, "m1qa-login-seal.key")
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(seal, b, 0600); err != nil {
		t.Fatal(err)
	}
	if err := ProvisionSocialM1QALoginTransactions(dir, seal); err != nil {
		t.Fatal(err)
	}
	return dir, seal, socialLoginHash("isolated prior QA registration"), socialLoginHash("isolated successor QA registration")
}

func TestLoginQAProvisioningUpgrade(t *testing.T) {
	ctx := context.Background()
	dir, seal, old, current := newRotationFixture(t)
	prev, err := openSocialLoginTransactionsBoundProfile(dir, seal, socialLoginM1QA, old)
	if err != nil {
		t.Fatal(err)
	}
	key := r160Key(40)
	orig := r160Begin(t, prev, key)
	before := r160File(t, prev)
	if err := prev.Close(); err != nil {
		t.Fatal(err)
	}
	// An ordinary unapproved reopen must still reject a changed registration.
	if h, e := openSocialLoginTransactionsBoundProfile(dir, seal, socialLoginM1QA, current); h != nil || !errors.Is(e, ErrSocialLoginCorrupt) {
		t.Fatal("unexpected implicit upgrade")
	}
	h, e := openLoginJournal(dir, seal, socialLoginM1QA, current, old+":"+current) // EXPLICIT
	if e != nil {
		t.Fatalf("successor cannot open the existing journal: %v", e)
	}
	defer h.Close()
	if _, e := h.View(ctx, orig.TransactionID(), orig.CookieBinding()); !errors.Is(e, ErrSocialLoginBinding) {
		t.Fatal("previous cookie accepted")
	}
	if v, e := h.ObserveOriginalStart(ctx, key); !errors.Is(e, ErrSocialLoginUnknown) || v.AuthorizeURL() != "" {
		t.Fatal("old start promoted")
	}
	if _, e := h.BeginOriginal(ctx, SocialLoginIntentB, key); !errors.Is(e, ErrSocialLoginConflict) {
		t.Fatal("old start recreated")
	}
	if v, e := h.RecoverStarts(ctx); e != nil || len(v) != 0 {
		t.Fatal("old attempt exported")
	}
	if !bytes.Equal(before, r160File(t, h)) {
		t.Fatal("old sealed bytes changed")
	}
	next := r160Begin(t, h, r160Key(41))
	all := r160File(t, h)
	if len(all) <= len(before) || !bytes.HasPrefix(all, before) {
		t.Fatal("old events overwritten")
	}
	if e = h.Close(); e != nil {
		t.Fatal(e)
	}
	h, e = openLoginJournal(dir, seal, socialLoginM1QA, current, old+":"+current)
	if e != nil {
		t.Fatal(e)
	}
	defer h.Close()
	v, e := h.ObserveOriginalStart(ctx, r160Key(41))
	if e != nil {
		t.Fatal(e)
	}
	r160Equal(t, next, v)
	if _, e = h.BeginOriginal(ctx, SocialLoginIntentA, key); !errors.Is(e, ErrSocialLoginConflict) {
		t.Fatal("old key lost across second restart")
	}
	if !bytes.Equal(all, r160File(t, h)) {
		t.Fatal("second restart wrote the journal")
	}
}

func TestLoginQAArchiveRequiresExactPredecessorAndSuccessor(t *testing.T) {
	dir, key, old, current := newRotationFixture(t)
	h, e := openSocialLoginTransactionsBoundProfile(dir, key, socialLoginM1QA, old)
	if e != nil {
		t.Fatal(e)
	}
	orig := r160Begin(t, h, r160Key(42))
	before := r160File(t, h)
	if e = h.Close(); e != nil {
		t.Fatal(e)
	}
	path := filepath.Join(dir, socialLoginM1QA.file())
	other := socialLoginHash("foreign")
	for _, pair := range []string{"", old, old + ":" + old, old + ":" + other, other + ":" + current, old + ":" + current + "0", current + ":" + old, old + ":" + current + ":" + other} {
		if v, err := openLoginJournal(dir, key, socialLoginM1QA, current, pair); v != nil || err == nil {
			t.Fatal("unapproved pair opened")
		}
		b, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(before, b) {
			t.Fatal("failed open changed existing journal")
		}
	}
	if v, err := openLoginJournal(dir, key, socialLoginProduction, current, old+":"+current); v != nil || !errors.Is(err, ErrSocialLoginBinding) {
		t.Fatal("QA prefix accepted by production")
	}
	v, e := openSocialLoginTransactionsBoundProfile(dir, key, socialLoginM1QA, old)
	if e != nil {
		t.Fatal(e)
	}
	again, e := v.ObserveOriginalStart(context.Background(), r160Key(42))
	if e != nil {
		t.Fatal(e)
	}
	r160Equal(t, orig, again)
	if e = v.Close(); e != nil {
		t.Fatal(e)
	}
	bad := bytes.Clone(before)
	bad[len(bad)-1] ^= 1
	if e := os.WriteFile(path, bad, 0600); e != nil {
		t.Fatal(e)
	}
	if w, err := openLoginJournal(dir, key, socialLoginM1QA, current, old+":"+current); w != nil || !errors.Is(err, ErrSocialLoginCorrupt) {
		t.Fatal("unverified prefix accepted")
	}
	if b, err := os.ReadFile(path); err != nil || !bytes.Equal(b, bad) {
		t.Fatal("old evidence lost")
	}
}
func TestLoginQAArchiveDuplicateAndReverseOrder(t *testing.T) {
	dir, key, old, current := newRotationFixture(t)
	h, e := openSocialLoginTransactionsBoundProfile(dir, key, socialLoginM1QA, old)
	if e != nil {
		t.Fatal(e)
	}
	orig := r160Begin(t, h, r160Key(44))
	prior := h.records[orig.TransactionID()]
	if e = h.Close(); e != nil {
		t.Fatal(e)
	}
	v, e := openLoginJournal(dir, key, socialLoginM1QA, current, old+":"+current)
	if e != nil {
		t.Fatal(e)
	}
	defer v.Close()
	if len(v.priorStarts) != 1 || len(v.records) != 0 {
		t.Fatal("mixed histories")
	}
	candidate := prior
	candidate.ProfileBinding = current
	candidate.OriginalStartKeyHash = socialLoginHash(r160Key(45))
	if v.validNext(candidate) {
		t.Fatal("archived ID accepted under another key")
	}
	candidate.ID = r160Key(46)
	candidate.OriginalStartKeyHash = prior.OriginalStartKeyHash
	if v.validNext(candidate) {
		t.Fatal("archived key accepted with another ID")
	}
	r160Begin(t, v, r160Key(47))
	validator := &SocialLoginTransactions{registration: old, records: make(map[string]socialLoginRecord)}
	if v.validateQAPrefixRecord(validator, prior) {
		t.Fatal("old event admitted after current generation")
	}
}
