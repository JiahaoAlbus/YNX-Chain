//go:build linux || darwin

package main

import (
	"bytes"
	"encoding/json"
	"errors"
	cb "github.com/JiahaoAlbus/YNX-Chain/internal/centralbrowserfamily"
	"testing"
)

func TestExplicitVersionPreservesQA14(t *testing.T) {
	var old, explicit bytes.Buffer
	if err := run([]string{"-mode", "candidate"}, &old); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"-mode", "candidate", "-version-code", "14"}, &explicit); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(old.Bytes(), explicit.Bytes()) {
		t.Fatal("default candidate changed")
	}
}

func TestNoCandidateDowngradeOrVerifyOverride(t *testing.T) {
	for _, code := range []string{"", "0", "1", "014", "0xf", "15.0", "-1", "16", "14,15", "latest"} {
		var output bytes.Buffer
		if err := run([]string{"-mode", "candidate", "-version-code", code}, &output); err == nil || output.Len() != 0 {
			t.Fatalf("invalid version %q returned a candidate", code)
		}
	}
	for _, args := range [][]string{
		{"-mode", "candidate", "-version-code", "15", "-version-code", "14"},
		{"-mode", "candidate", "--version-code=14", "-version-code=15"},
		{"-mode", "verify", "-version-code", "14", "-startup", "/nonexistent/public", "-registration-id", "negative", "-revision", "1"},
	} {
		var output bytes.Buffer
		if err := run(args, &output); err != errUsage || output.Len() != 0 {
			t.Fatal("ambiguous version or runtime override allowed", err)
		}
	}
}

func TestQA15InspectAndPinnedStartupFields(t *testing.T) {
	var buf bytes.Buffer
	if err := run([]string{"-mode", "candidate", "-version-code", "15"}, &buf); err != nil {
		t.Fatal(err)
	}
	var result struct {
		Android  cb.SocialM1QAAndroidCandidate `json:"android"`
		Verified *bool                         `json:"registrationVerified"`
	}
	if err := json.Unmarshal(buf.Bytes(), &result); err != nil || result.Verified == nil || *result.Verified || result.Android.VersionCode != 15 {
		t.Fatal("QA15 inspection must return only unverified public metadata", err)
	}
	a := result.Android
	old, err := cb.SocialM1QA14AndroidCandidate()
	if err != nil {
		t.Fatal(err)
	}
	// In-memory parser checks only. The three unrelated public digests below
	// do not identify a Root, profile or registry. No file is opened.
	fields := map[string]any{
		"rootPath": "/nonexistent/root", "rootBytes": 1, "rootDigest": old.TargetArtifactDigest,
		"profilePath": "/nonexistent/profile", "profileBytes": 1, "profileDigest": old.CallbackManifestDigest,
		"expectedRegistryDigest":         old.PackagedManifestSHA256,
		"expectedTargetArtifactDigest":   a.TargetArtifactDigest,
		"expectedCallbackManifestDigest": a.CallbackManifestDigest,
		"expectedAssetLinksDigest":       a.AssetLinksFileSHA256,
		"expectedCertificateDigest":      a.CertificateDigest,
	}
	raw, err := json.Marshal(fields)
	if err != nil {
		t.Fatal(err)
	}
	c, err := profileFields(raw, hash(raw))
	if err != nil {
		t.Fatal("QA15 startup metadata", err)
	}
	got, err := cb.SocialM1QAAndroidForProfile(c)
	if err != nil || got != a {
		t.Fatal("wrong QA15 startup version", err)
	}
	for _, change := range [][2]string{{a.CallbackManifestDigest, old.CallbackManifestDigest}, {a.TargetArtifactDigest, old.TargetArtifactDigest}} {
		mixed := bytes.Replace(raw, []byte(change[0]), []byte(change[1]), 1)
		if bytes.Equal(mixed, raw) {
			t.Fatal("ineffective mixed control")
		}
		if _, err := profileFields(mixed, hash(mixed)); !errors.Is(err, errMismatch) {
			t.Fatal("startup accepted a mixed version", err)
		}
	}
}
