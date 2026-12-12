//go:build linux || darwin

package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	cb "github.com/JiahaoAlbus/YNX-Chain/internal/centralbrowserfamily"
)

func hash(raw []byte) string { sum := sha256.Sum256(raw); return hex.EncodeToString(sum[:]) }

func TestCandidateOnly(t *testing.T) {
	var buf bytes.Buffer
	if err := run([]string{"-mode", "candidate"}, &buf); err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(buf.Bytes(), &m); err != nil {
		t.Fatal(err)
	}
	a, ok := m["android"].(map[string]any)
	if !ok || m["registrationVerified"] != false || a["versionCode"] != float64(14) || len(m) != 2 {
		t.Fatal("candidate output escalated")
	}
}

func TestNoLinkedTrustNoOutput(t *testing.T) {
	var buf bytes.Buffer
	args := []string{"-mode", "verify", "-startup", "/nonexistent/qa14-public-config", "-registration-id", "negative", "-revision", "1"}
	err := run(args, &buf)
	if !errors.Is(err, errStartup) || buf.Len() != 0 {
		t.Fatal("missing startup input accepted or leaked output")
	}
	for _, in := range [][]string{
		nil, {"-mode", "verify", "-registry-digest", strings.Repeat("a", 64)},
		{"-mode", "candidate", "-revision", "1"}, {"-mode", "candidate", "-registry-digest", "invalid"},
		{"-mode", "candidate", "-startup", "/unused"}, {"-mode", "candidate", "-registration-id", "x"},
		{"-mode", "candidate", "-root", "/unused"}, {"-mode", "approve"},
	} {
		if err := run(in, &buf); err == nil || buf.Len() != 0 {
			t.Fatal("input confusion or leaked output")
		}
	}
}

// Negative parser controls only. No startup pin is linked or modified. No
// underlying files exist, and no profile, root or registry is manufactured.
func TestProfileFieldsOnlyFromOneBuffer(t *testing.T) {
	a, err := cb.SocialM1QA14AndroidCandidate()
	if err != nil {
		t.Fatal(err)
	}
	m := map[string]any{
		"rootPath": "/nonexistent/root", "rootDigest": hash([]byte("missing root")), "rootBytes": 1,
		"profilePath": "/nonexistent/profile", "profileDigest": hash([]byte("missing profile")), "profileBytes": 1,
		"expectedRegistryDigest":         hash([]byte("missing registry")),
		"expectedTargetArtifactDigest":   a.TargetArtifactDigest,
		"expectedCertificateDigest":      a.CertificateDigest,
		"expectedCallbackManifestDigest": a.CallbackManifestDigest,
		"expectedAssetLinksDigest":       a.AssetLinksFileSHA256,
	}
	raw, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	c, err := profileFields(raw, hash(raw))
	if err != nil || c.Now == nil || c.ExpectedRegistryDigest != m["expectedRegistryDigest"] {
		t.Fatal("metadata projection failed")
	}
	if _, err = profileFields(append(bytes.Clone(raw), ' '), hash(raw)); !errors.Is(err, errMismatch) {
		t.Fatal("digest of different buffer accepted")
	}
	for _, bad := range [][]byte{
		append(bytes.Clone(raw), []byte("{}")...),
		append(bytes.Clone(raw[:len(raw)-1]), []byte(`,"rootBytes":1}`)...),
		bytes.Replace(raw, []byte(`"profileBytes":1`), []byte(`"profileBytes":1.0`), 1),
		bytes.Replace(raw, []byte("expectedRegistryDigest"), []byte("different"), 1),
		bytes.Replace(raw, []byte("profilePath"), []byte("rootPath"), 1),
		bytes.Replace(raw, []byte("/nonexistent/root"), []byte("/nonexistent/profile.registry"), 1),
		bytes.Replace(raw, []byte(a.CertificateDigest), []byte(hash(nil)), 1),
		bytes.Replace(raw, []byte(a.TargetArtifactDigest), []byte(hash(nil)), 1),
		bytes.Replace(raw, []byte(a.CallbackManifestDigest), []byte(hash(nil)), 1),
		bytes.Replace(raw, []byte(a.AssetLinksFileSHA256), []byte(hash(nil)), 1),
	} {
		if bytes.Equal(raw, bad) {
			t.Fatal("bad input unchanged")
		}
		if _, err = profileFields(bad, hash(bad)); !errors.Is(err, errMismatch) {
			t.Fatal("bad metadata accepted")
		}
	}
}
