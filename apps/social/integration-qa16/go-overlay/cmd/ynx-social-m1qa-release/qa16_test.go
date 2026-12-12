//go:build linux || darwin

package main

import (
	"bytes"
	"encoding/json"
	"testing"

	cb "github.com/JiahaoAlbus/YNX-Chain/internal/centralbrowserfamily"
)

func TestQA16InspectByExactArtifact(t *testing.T) {
	const apk = "0caab0c60c38c70e4a4394cad009d0ccecbe644fd4aca80d8f7a7f776540b7c2"
	var out bytes.Buffer
	if err := run([]string{"-mode", "candidate", "-version-code", "16", "-apk-sha256", apk}, &out); err != nil {
		t.Fatal(err)
	}
	var result struct {
		Android  cb.SocialM1QAAndroidCandidate `json:"android"`
		Verified *bool                         `json:"registrationVerified"`
	}
	if err := json.Unmarshal(out.Bytes(), &result); err != nil || result.Verified == nil || *result.Verified ||
		result.Android.VersionCode != 16 || result.Android.TargetArtifactDigest != apk {
		t.Fatal("wrong public inspection result", err)
	}
	old, err := cb.SocialM1QAAndroidCandidateForVersion(15)
	if err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"-mode", "candidate", "-version-code", "16"},
		{"-mode", "candidate", "-version-code", "16", "-apk-sha256", old.TargetArtifactDigest},
		{"-mode", "candidate", "-version-code", "15", "-apk-sha256", apk},
		{"-mode", "candidate", "-version-code", "16", "-apk-sha256", apk, "-apk-sha256", apk},
		{"-mode", "candidate", "-apk-sha256", apk},
		{"-mode", "verify", "-apk-sha256", apk, "-startup", "/nonexistent", "-registration-id", "negative", "-revision", "1"},
	} {
		out.Reset()
		if e := run(args, &out); e != errUsage || out.Len() != 0 {
			t.Fatal("unexpected selector or runtime override", e)
		}
	}
}
