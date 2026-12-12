//go:build linux || darwin

package centralbrowserfamily

import (
	"bytes"
	"strconv"
	"testing"
)

// The registry slot here contains the actual digest of public candidate
// metadata, deliberately NOT a registry. Never link it or open a live owner.
func inspectionFields(a SocialM1QAAndroidCandidate) SocialM1QATrustedProfileConfig {
	return SocialM1QATrustedProfileConfig{
		ExpectedTargetArtifactDigest:   a.TargetArtifactDigest,
		ExpectedCertificateDigest:      a.CertificateDigest,
		ExpectedCallbackManifestDigest: a.CallbackManifestDigest,
		ExpectedAssetLinksDigest:       a.AssetLinksFileSHA256,
		ExpectedRegistryDigest:         qa14CandidateSHA,
	}
}

func TestAndroidVersionConsistency(t *testing.T) {
	seen := map[int]bool{}
	for _, b := range androidBuilds() {
		if seen[b.code] {
			t.Fatal("ambiguous version")
		}
		seen[b.code] = true
		t.Run(strconv.Itoa(b.code), func(t *testing.T) {
			a, err := SocialM1QAAndroidCandidateForVersion(b.code)
			if err != nil || a.VersionCode != b.code || a.VersionName != b.name || a.TargetArtifactDigest != b.apk || a.CallbackManifestDigest != b.callbackSHA {
				t.Fatal("wrong build", err)
			}
			c := inspectionFields(a)
			recovered, err := SocialM1QAAndroidForProfile(c)
			if err != nil || recovered != a {
				t.Fatal("startup metadata shifted builds")
			}
			digest, err := SocialM1QAReleaseDigestForVersion(b.code, c.ExpectedRegistryDigest)
			if err != nil {
				t.Fatal(err)
			}
			if selected, e := socialM1QAStartupAndroid(c, digest); e != nil || selected != a {
				t.Fatal("release serialization and dispatch disagree")
			}
			for _, pin := range []string{"", "legacy-p02r10", digest + "\n", digest[:63], a.TargetArtifactDigest} {
				if d, e := socialM1QAStartupAndroid(c, pin); e == nil || d != (SocialM1QAAndroidCandidate{}) {
					t.Fatal("bad or missing pin selected Android")
				}
			}
			// A changed registry must also change the selection, even when the
			// APK, callback and all other Android facts are byte-identical.
			c.ExpectedRegistryDigest = qa14CallbackSHA
			if _, e := socialM1QAStartupAndroid(c, digest); e == nil {
				t.Fatal("registry changed under the same pin")
			}
			c = inspectionFields(a)
			for i := 0; i < 4; i++ {
				mixed := c
				fields := []*string{&mixed.ExpectedTargetArtifactDigest, &mixed.ExpectedCallbackManifestDigest, &mixed.ExpectedCertificateDigest, &mixed.ExpectedAssetLinksDigest}
				*fields[i] = qa14CandidateSHA
				wrong, e := socialM1QAReleaseDigest(mixed)
				if e != nil {
					t.Fatal(e)
				}
				if _, e := socialM1QAStartupAndroid(mixed, wrong); e == nil {
					t.Fatalf("mixed Android field %d passed under its own hash", i)
				}
			}
			for i := 0; i < 4; i++ {
				altered := b
				switch i {
				case 0:
					altered.candidate = bytes.TrimSpace(b.candidate)
				case 1:
					altered.callback = append(bytes.Clone(b.callback), ' ')
				case 2:
					altered.code++
				case 3:
					altered.name += "-other"
				}
				if _, err := altered.decode(); err == nil {
					t.Fatal("modified original data or version accepted")
				}
			}
		})
	}
	if !seen[14] {
		t.Fatal("QA14 removed")
	}
}

func TestAndroidStartupRejectsUnlistedPair(t *testing.T) {
	c := inspectionFields(SocialM1QAAndroidCandidate{
		TargetArtifactDigest: qa14CandidateSHA, CallbackManifestDigest: qa14APK,
		CertificateDigest: qa14Signer, AssetLinksFileSHA256: qa14CallbackSHA,
	})
	pin, err := socialM1QAReleaseDigest(c)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := socialM1QAStartupAndroid(c, pin); err == nil {
		t.Fatal("unlisted pair treated as a general release")
	}
	if _, err := SocialM1QAAndroidCandidateForVersion(0); err == nil {
		t.Fatal("zero version fell back")
	}
	if _, err := SocialM1QAReleaseDigestForVersion(0, qa14CandidateSHA); err == nil {
		t.Fatal("unlisted release yielded digest")
	}
}

func TestAndroidCallbackContractCannotDrift(t *testing.T) {
	for _, pair := range [][2]string{
		{"autoVerify\":true", "autoVerify\":false"},
		{"m1qa/callback", "m1qa/callback/"},
		{"exact", "prefix"},
		{"https", "http"},
		{"social.ynxweb4.com", "example.invalid"},
		{"QaLoginCallbackActivity", "OtherActivity"},
	} {
		altered := bytes.Replace(qa14Callback, []byte(pair[0]), []byte(pair[1]), 1)
		v, err := m1parse(bytes.TrimSuffix(altered, []byte{'\n'}))
		if err != nil || bytes.Equal(altered, qa14Callback) {
			t.Fatal("negative control is invalid")
		}
		if sameLoginCallback(v["callback"]) {
			t.Fatal("callback drift", pair[0])
		}
	}
}

func TestVersionNameAndCodeAreOnePair(t *testing.T) {
	const r4 = "1.0.12-INCOMPLETE-QA-P02R25-R4"
	if !validAndroidVersion(15, r4) || !validAndroidVersion(14, qa14Version) ||
		validAndroidVersion(14, r4) || validAndroidVersion(15, qa14Version) || validAndroidVersion(15, r4+" ") {
		t.Fatal("version labels crossed")
	}
}

func TestQA15R4ActualPublicPairAndCrossVersionRefusal(t *testing.T) {
	old, err := SocialM1QA14AndroidCandidate()
	if err != nil {
		t.Fatal(err)
	}
	next, err := SocialM1QAAndroidCandidateForVersion(15)
	if err != nil {
		t.Fatal("QA15-2 not selectable", err)
	}
	if next.VersionCode != 15 || next.VersionName != "1.0.12-INCOMPLETE-QA-P02R25-R4" ||
		next.TargetArtifactDigest != "762597c874ffbb50216a7db7daab14d33abfaebf7e111ac6811d014f15b8fdcb" ||
		next.CallbackManifestDigest != "b650d23c59cb9e83ba62487fbb33900711a6812207866065c01d8efdd14f097a" ||
		next.PackagedManifestSHA256 != "619ce42d2b231ab25250f0fd8b412014893f0adaa66508e450c96ec72e22b823" ||
		next.CertificateDigest != old.CertificateDigest || next.AssetLinksFileSHA256 != old.AssetLinksFileSHA256 ||
		next.PackageID != old.PackageID || next.Status != old.Status {
		t.Fatal("unexpected QA15-2 original")
	}
	a, b := inspectionFields(old), inspectionFields(next)
	// Serialization controls use public non-registry bytes. They are not
	// linked into the binary and cannot open the real constructor.
	d14, e14 := SocialM1QA14ReleaseDigest(a.ExpectedRegistryDigest)
	d15, e15 := SocialM1QAReleaseDigestForVersion(15, b.ExpectedRegistryDigest)
	if e14 != nil || e15 != nil || d14 == d15 {
		t.Fatal("versions collapsed")
	}
	if _, e := socialM1QAStartupAndroid(a, d15); e == nil {
		t.Fatal("QA15 digest selected QA14")
	}
	if _, e := socialM1QAStartupAndroid(b, d14); e == nil {
		t.Fatal("QA14 digest selected QA15")
	}
	for _, c := range []SocialM1QATrustedProfileConfig{a, b} {
		if c.ExpectedTargetArtifactDigest == old.TargetArtifactDigest {
			c.ExpectedCallbackManifestDigest = next.CallbackManifestDigest
		} else {
			c.ExpectedCallbackManifestDigest = old.CallbackManifestDigest
		}
		mixed, err := socialM1QAReleaseDigest(c)
		if err != nil {
			t.Fatal(err)
		}
		if _, e := SocialM1QAAndroidForProfile(c); e == nil || socialM1QASelectedRelease(c, mixed) {
			t.Fatal("cross-version callback mix accepted")
		}
	}
	// Unmodified legacy selector cannot acquire even the test's existing
	// malformed public input files under the QA15 Android tuple.
	bad := qa14NegativeInputs(t)
	bad.ExpectedTargetArtifactDigest = next.TargetArtifactDigest
	bad.ExpectedCallbackManifestDigest = next.CallbackManifestDigest
	if p, e := OpenSocialM1QATrustedProfile(bad); e == nil || p != nil {
		t.Fatal("QA15 acquired resources without release pin")
	}
}
