//go:build linux || darwin

package kernel

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// A sealed header records no request IDs. It must authenticate before either
// generation can use it. A missing original remains unknown in both generations.
func TestQASealedHeaderSwitchAndOriginals(t *testing.T) {
	ctx := context.Background()
	dir, seal, prior, next := newRotationFixture(t)
	path := filepath.Join(dir, socialLoginM1QA.file())
	image, err := os.ReadFile(path)
	if err != nil || len(image) != len(socialLoginMagic)+32+12+16 {
		t.Fatal("unexpected sealed header")
	}
	open := func(id string) *SocialLoginTransactions {
		h, e := openSocialLoginTransactionsBoundProfile(dir, seal, socialLoginM1QA, id)
		if e != nil {
			t.Fatal(e)
		}
		return h
	}
	closeStore := func(h *SocialLoginTransactions) {
		if e := h.Close(); e != nil {
			t.Fatal(e)
		}
	}
	observeMissing := func(h *SocialLoginTransactions) {
		for _, id := range []byte{70, 71} {
			v, e := h.ObserveOriginalStart(ctx, r160Key(id))
			if !errors.Is(e, ErrSocialLoginUnknown) || v.TransactionID() != "" || v.CookieBinding() != "" || v.AuthorizeURL() != "" {
				t.Fatal("untracked legacy request inferred or navigable")
			}
		}
	}
	for _, id := range []string{prior, next, prior} {
		h := open(id)
		observeMissing(h)
		if len(h.records) != 0 || !bytes.Equal(image, r160File(t, h)) {
			t.Fatal("read-only open modified header")
		}
		closeStore(h)
	}
	h := open(next)
	// A different, explicitly started QA fixture. No replay of either absent key.
	original := r160Begin(t, h, r160Key(72))
	after := r160File(t, h)
	if len(after) <= len(image) || !bytes.HasPrefix(after, image) {
		t.Fatal("generation did not append")
	}
	closeStore(h)
	if v, e := openSocialLoginTransactionsBoundProfile(dir, seal, socialLoginM1QA, prior); v != nil || !errors.Is(e, ErrSocialLoginCorrupt) {
		t.Fatal("unsafe downgrade accepted")
	}
	h = open(next)
	defer closeStore(h)
	observeMissing(h)
	got, e := h.ObserveOriginalStart(ctx, r160Key(72))
	if e != nil {
		t.Fatal(e)
	}
	r160Equal(t, original, got)
	if !bytes.Equal(after, r160File(t, h)) {
		t.Fatal("lookup or refused downgrade modified accepted history")
	}
}

func TestQASealedHeaderCannotBeReplacedBySizeCheck(t *testing.T) {
	dir, seal, _, next := newRotationFixture(t)
	path := filepath.Join(dir, socialLoginM1QA.file())
	b, e := os.ReadFile(path)
	if e != nil {
		t.Fatal(e)
	}
	b[len(b)-1] ^= 1
	if e = os.WriteFile(path, b, 0600); e != nil {
		t.Fatal(e)
	}
	if v, e := openSocialLoginTransactionsBoundProfile(dir, seal, socialLoginM1QA, next); v != nil || !errors.Is(e, ErrSocialLoginCorrupt) {
		t.Fatal("modified same-size header accepted")
	}
	if a, e := os.ReadFile(path); e != nil || !bytes.Equal(a, b) {
		t.Fatal("unverified history overwritten")
	}
}
