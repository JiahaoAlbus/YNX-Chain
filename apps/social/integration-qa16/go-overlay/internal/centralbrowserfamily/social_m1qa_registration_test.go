//go:build linux || darwin

package centralbrowserfamily

import (
	"bytes"
	"context"
	"errors"
	"os"
	"strings"
	"testing"
)

func TestQA14PublicBundle(t *testing.T) {
	a, err := SocialM1QA14AndroidCandidate()
	if err != nil || a.PackageID != "com.ynx.social.m1qa" || a.VersionCode != 14 || a.VersionName != "1.0.12-INCOMPLETE-QA-P02R25-R3" ||
		a.TargetArtifactDigest != "4a87dc9fc7488aab754c51cd345faaa761a47b478eca1c35de079f58e79c6ba4" ||
		a.CertificateDigest != "d4e562610ecb4e304fa00ee07e7adae7da862ce108bda7bdfe933c28831f154e" ||
		a.AssetLinksFileSHA256 != "f8965a46e28dc2ab144cbd4f4f919742af60492988710dc5c8e754b647bcb825" ||
		a.CallbackManifestDigest != "a22e98c299527bc86504ba79a025e934b35546b413e357342ec7ec37d42109a1" {
		t.Fatal("wrong QA14 public bytes", err)
	}
	for _, pair := range [][2]string{{"m1qa", "m2qa"}, {"sso/m1qa/callback", "sso/m1qa/elsewhere"}, {"d4e56261", "a4e56261"}, {"autoVerify\":true", "autoVerify\":false"}, {"versionCode\":14", "versionCode\":15"}} {
		bad := bytes.Replace(qa14Callback, []byte(pair[0]), []byte(pair[1]), 1)
		if bytes.Equal(bad, qa14Callback) {
			t.Fatal("test did not alter callback")
		}
		if _, err := qa14AndroidCandidate(qa14Candidate, bad); err == nil {
			t.Fatal("accepted changed callback")
		}
	}
	if _, err := qa14AndroidCandidate(bytes.TrimSpace(qa14Candidate), qa14Callback); err == nil {
		t.Fatal("accepted rewritten candidate")
	}
}

// Only malformed public files. No signed fixture, approval or usable registry.
func qa14NegativeInputs(t *testing.T) SocialM1QATrustedProfileConfig {
	t.Helper()
	c := socialCurrentProfilePartialConfig(t, false)
	a, err := SocialM1QA14AndroidCandidate()
	if err != nil {
		t.Fatal(err)
	}
	c.ExpectedTargetArtifactDigest = a.TargetArtifactDigest
	c.ExpectedCallbackManifestDigest = a.CallbackManifestDigest
	c.ExpectedAssetLinksDigest = a.AssetLinksFileSHA256
	c.ExpectedCertificateDigest = a.CertificateDigest
	return c
}

func TestQA14MixedInputNeverAcquiresFiles(t *testing.T) {
	c := qa14NegativeInputs(t)
	for i := 0; i < 4; i++ {
		bad := c
		fields := []*string{&bad.ExpectedTargetArtifactDigest, &bad.ExpectedCertificateDigest, &bad.ExpectedCallbackManifestDigest, &bad.ExpectedAssetLinksDigest}
		*fields[i] = m1sha([]byte("wrong release"))
		// Even a consistently hashed mix is not the QA14 Android input.
		wrong, err := socialM1QAReleaseDigest(bad)
		if err != nil {
			t.Fatal(err)
		}
		if socialM1QASelectedRelease(bad, wrong) {
			t.Errorf("linked hash alone admitted mixed Android field %d", i)
		}
	}
	if p, err := OpenSocialM1QATrustedProfile(c); err == nil || p != nil {
		t.Fatal("legacy executable acquired QA14 files")
	}
}

func TestQA14OriginalRegistryBytesAndIdentity(t *testing.T) {
	// Arbitrary NON-registry bytes exercise file custody only. No profile is
	// constructed from them, and no signature or registration is created.
	for _, scenario := range []string{"missing", "symlink", "root-alias", "hardlink", "oversize", "wrong-digest", "changed", "replaced"} {
		t.Run(scenario, func(t *testing.T) {
			c := qa14NegativeInputs(t)
			raw := []byte("not a registration\n")
			path := c.ProfilePath + ".registry"
			c.ExpectedRegistryDigest = m1sha(raw)
			must := func(err error) {
				t.Helper()
				if err != nil {
					t.Fatal(err)
				}
			}
			switch scenario {
			case "missing":
			case "symlink":
				must(os.Symlink(c.ProfilePath, path))
			case "hardlink":
				must(os.Link(c.ProfilePath, path))
			case "root-alias":
				c.RootPath = path
				must(os.WriteFile(path, raw, 0600))
			case "oversize":
				must(os.WriteFile(path, bytes.Repeat([]byte("X"), 16385), 0600))
			default:
				must(os.WriteFile(path, raw, 0600))
			}
			if scenario == "wrong-digest" {
				c.ExpectedRegistryDigest = m1sha(bytes.TrimSpace(raw))
			}
			held, err := qa14HoldRegistry(c)
			defer func() {
				for _, h := range held {
					if e := h.closeOriginalOnce(); e != nil {
						t.Error(e)
					}
				}
			}()
			if scenario != "changed" && scenario != "replaced" {
				if err == nil {
					t.Fatal("accepted missing, aliased or mismatched registry")
				}
				if scenario == "wrong-digest" {
					if len(held) == 0 {
						t.Fatal("partial custody lost")
					}
					for _, h := range held {
						_, e := h.file.Stat()
						must(e)
					}
				}
				return
			}
			must(err)
			h := held[len(held)-1]
			must(m1check(h))
			if scenario == "changed" {
				changed := bytes.Clone(raw)
				changed[0] ^= 1
				must(os.WriteFile(path, changed, 0600))
			} else {
				must(os.WriteFile(path+".new", raw, 0600))
				must(os.Rename(path+".new", path))
			}
			if !errors.Is(m1check(h), ErrSocialM1QAProfileInvalid) {
				t.Fatal("stale held file remained current")
			}
		})
	}
}

func TestQA14RegistrationVersionCannotBeProjectedFromPublicInputs(t *testing.T) {
	c := qa14NegativeInputs(t)
	pin, err := SocialM1QA14ReleaseDigest(c.ExpectedRegistryDigest)
	if err != nil || !socialM1QASelectedRelease(c, pin) {
		t.Fatal("version encoder mismatch")
	}
	if _, err = SocialM1QA14ReleaseDigest(strings.Repeat("A", 64)); err == nil {
		t.Fatal("accepted noncanonical digest")
	}
	c.ExpectedRegistryDigest = m1sha([]byte("different bytes"))
	if socialM1QASelectedRelease(c, pin) {
		t.Fatal("mixed registry passed")
	}
	b := SocialM1QAProfileBinding{RegistrationID: "negative-only", Revision: 7, RegistryDigest: c.ExpectedRegistryDigest}
	for _, tt := range []struct {
		id       string
		revision int64
		digest   string
	}{
		{"other", 7, b.RegistryDigest}, {b.RegistrationID, 6, b.RegistryDigest}, {b.RegistrationID, 8, b.RegistryDigest},
		{b.RegistrationID, 7, m1sha(nil)}, {b.RegistrationID, 7, ""},
	} {
		if b.matchesRegistration(tt.id, tt.revision, tt.digest) {
			t.Fatal("wrong registration version accepted")
		}
	}
	for _, p := range []*SocialM1QATrustedProfile{nil, {}, {binding: b}} {
		v, err := p.RegistrationVersion(context.Background(), b.RegistrationID, b.Revision)
		if err == nil || v != (SocialM1QARegistrationVersion{}) {
			t.Fatal("unsigned data yielded version")
		}
	}
}

func TestQA14DetachedMalformedSignatureFails(t *testing.T) {
	// Deliberately invalid octets only. No keygen or signature creation.
	for _, n := range []int{0, 31, 32, 33} {
		for _, m := range []int{0, 63, 64, 65} {
			if m1profileSignatureValid(bytes.Repeat([]byte{0xff}, n), []byte("{}"), bytes.Repeat([]byte{0xff}, m)) {
				t.Fatal("invalid signature accepted")
			}
		}
	}
}

func TestQA14OriginalClockWindowAndRollback(t *testing.T) {
	// Exercise the real clock comparison without ever setting ready or opening
	// an account, a signer, or a valid profile.
	for _, tt := range []struct {
		name  string
		times []int64
		valid []bool
	}{
		{"not-yet-issued", []int64{99, 100}, []bool{false, false}},
		{"exclusive-expiry", []int64{100, 199, 200, 199}, []bool{true, true, false, false}},
		{"rollback-sticky", []int64{110, 109, 120}, []bool{true, false, false}},
		{"invalid-time", []int64{-1, 150}, []bool{false, false}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			p := &SocialM1QATrustedProfile{binding: SocialM1QAProfileBinding{IssuedAtMs: 100, ExpiresAtMs: 200}, last: -1}
			for i, at := range tt.times {
				if p.observeTime(at) != tt.valid[i] || p.ready {
					t.Fatalf("incorrect result at %d", at)
				}
			}
		})
	}
}

func TestQA14MaximumValidity(t *testing.T) {
	if !m1validProfileWindow(1, 86400001) {
		t.Fatal("24 hour limit should be inclusive")
	}
	for _, pair := range [][2]int64{{-1, 1}, {5, 5}, {6, 5}, {0, 86400001}, {9007199254740991, 9007199254740992}} {
		if m1validProfileWindow(pair[0], pair[1]) {
			t.Fatal("invalid signed validity window accepted")
		}
	}
}
