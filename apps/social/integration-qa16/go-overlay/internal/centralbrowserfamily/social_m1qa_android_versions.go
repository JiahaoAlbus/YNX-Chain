//go:build linux || darwin

package centralbrowserfamily

import (
	"bytes"
	_ "embed"
	"encoding/json"
)

// One entry represents one reviewed pair of original public files. An entry
// never supplies a registry, Root, signer authority, or an admitted startup.
type androidBuild struct {
	code                                         int
	name, apk, signer, candidateSHA, callbackSHA string
	candidate, callback                          []byte
}

func qa14Build() androidBuild {
	return androidBuild{
		code: 14, name: qa14Version, apk: qa14APK, signer: qa14Signer,
		candidateSHA: qa14CandidateSHA, callbackSHA: qa14CallbackSHA,
		candidate: qa14Candidate, callback: qa14Callback,
	}
}

// Original QA15-2 public release inputs. Only these exact R4 bytes are
// embedded. Runtime startup metadata cannot supply or replace a candidate.
//
//go:embed qa15/CANDIDATE.json
var qa15Candidate []byte

//go:embed qa15/QA15_CALLBACK_MANIFEST.json
var qa15Callback []byte

const qa15Version = "1.0.12-INCOMPLETE-QA-P02R25-R4"

// QA16-1 public originals. No registry or trust input is embedded here.
//
//go:embed qa16/CANDIDATE.json
var qa16Candidate []byte

//go:embed qa16/QA16_CALLBACK_MANIFEST.json
var qa16Callback []byte

const qa16Version = "1.0.12-INCOMPLETE-QA-P02R25-R5"

func androidBuilds() []androidBuild {
	return []androidBuild{
		qa14Build(),
		{
			code: 15, name: qa15Version,
			apk:          "762597c874ffbb50216a7db7daab14d33abfaebf7e111ac6811d014f15b8fdcb",
			signer:       qa14Signer, // The same certificate is present in both public originals.
			candidateSHA: "9962b8041cd557c163bb2e9c3f0d6b79f775145af19ff623259b32d47789dd5f",
			callbackSHA:  "b650d23c59cb9e83ba62487fbb33900711a6812207866065c01d8efdd14f097a",
			candidate:    qa15Candidate, callback: qa15Callback,
		},
		{
			code: 16, name: qa16Version,
			apk:          "0caab0c60c38c70e4a4394cad009d0ccecbe644fd4aca80d8f7a7f776540b7c2",
			signer:       qa14Signer,
			candidateSHA: "c8b1244a9c03f919392e4262852982cc4a2f57e094b407e2efe0616734dc7ab5",
			callbackSHA:  "ebe4b0caff71e525897b2cd44bfab390a50eb5e7f37dba3bfa58ac2724bd9a91",
			candidate:    qa16Candidate, callback: qa16Callback,
		},
	}
}

// Version labels alone cannot select a build. Both original file hashes,
// the APK digest and the signer are independently fixed for each entry.
func validAndroidVersion(code int, name string) bool {
	return code == 14 && name == qa14Version ||
		code == 15 && name == qa15Version ||
		code == 16 && name == qa16Version
}

func (b androidBuild) decode() (SocialM1QAAndroidCandidate, error) {
	var a SocialM1QAAndroidCandidate
	if !validAndroidVersion(b.code, b.name) || m1sha(b.candidate) != b.candidateSHA || m1sha(b.callback) != b.callbackSHA ||
		json.Unmarshal(b.candidate, &a) != nil || a.PackageID != qa14Package ||
		a.VersionCode != b.code || a.VersionName != b.name || a.TargetArtifactDigest != b.apk ||
		a.CertificateDigest != b.signer || a.CallbackManifestDigest != b.callbackSHA ||
		!m1hash(a.TargetArtifactDigest) || !m1hash(a.CertificateDigest) ||
		!m1hash(a.AssetLinksFileSHA256) || !m1hash(a.PackagedManifestSHA256) ||
		a.Status != "PUBLIC_CANDIDATE_ONLY_NO_REGISTRATION_OR_GRANT" ||
		a.AndroidDomainVerified != "VERIFY_SEPARATELY_ON_DEVICE" {
		return SocialM1QAAndroidCandidate{}, ErrSocialM1QAProfileInvalid
	}
	// One LF belongs to the Android digest, not to the canonical JSON object.
	v, err := m1parse(bytes.TrimSuffix(b.callback, []byte{'\n'}))
	signers, ok := v["signerSha256"].([]any)
	if err != nil || !m1exact(v, "schema", "package", "versionCode", "versionName", "signerSha256", "callback") ||
		!ok || len(signers) != 1 || signers[0] != a.CertificateDigest ||
		m1str(v, "schema") != "ynx.social.qa-apk-callback-manifest.v1" ||
		m1str(v, "package") != a.PackageID || m1int(v, "versionCode") != int64(a.VersionCode) ||
		m1str(v, "versionName") != a.VersionName || !sameLoginCallback(v["callback"]) {
		return SocialM1QAAndroidCandidate{}, ErrSocialM1QAProfileInvalid
	}
	return a, nil
}

// A new APK version cannot change the login redirect, exported activity,
// launch flags, host or path matching semantics of the existing service.
func sameLoginCallback(value any) bool {
	const expected = `{"component":"com.ynx.social.matrix.VeilSocialQaLoginCallbackActivity","excludeFromRecents":true,"exported":true,"intentFilters":[{"actions":["android.intent.action.VIEW"],"autoVerify":true,"categories":["android.intent.category.BROWSABLE","android.intent.category.DEFAULT"],"data":[{"host":"social.ynxweb4.com","path":{"match":"exact","value":"/sso/m1qa/callback"},"scheme":"https"}]}],"launchMode":"standard"}`
	raw, err := m1canonical(value)
	return err == nil && string(raw) == expected
}

// SocialM1QAAndroidCandidateForVersion is for offline inspection only.
// Unavailable versions never fall back to another candidate.
func SocialM1QAAndroidCandidateForVersion(code int) (SocialM1QAAndroidCandidate, error) {
	var selected SocialM1QAAndroidCandidate
	for _, b := range androidBuilds() {
		if b.code != code {
			continue
		}
		if selected.VersionCode != 0 {
			return SocialM1QAAndroidCandidate{}, ErrSocialM1QAProfileInvalid
		}
		a, err := b.decode()
		if err != nil {
			return SocialM1QAAndroidCandidate{}, err
		}
		selected = a
	}
	if selected.VersionCode == 0 {
		return selected, ErrSocialM1QAProfileNotConfigured
	}
	return selected, nil
}

func (a SocialM1QAAndroidCandidate) matchesProfile(c SocialM1QATrustedProfileConfig) bool {
	return a.VersionCode > 0 && a.TargetArtifactDigest == c.ExpectedTargetArtifactDigest &&
		a.CallbackManifestDigest == c.ExpectedCallbackManifestDigest && a.CertificateDigest == c.ExpectedCertificateDigest &&
		a.AssetLinksFileSHA256 == c.ExpectedAssetLinksDigest && m1hash(c.ExpectedRegistryDigest)
}

// SocialM1QAAndroidForProfile accepts only an entire embedded Android tuple.
// It is a consistency check; no startup or profile verification is implied.
func SocialM1QAAndroidForProfile(c SocialM1QATrustedProfileConfig) (SocialM1QAAndroidCandidate, error) {
	var selected SocialM1QAAndroidCandidate
	for _, b := range androidBuilds() {
		if c.ExpectedTargetArtifactDigest != b.apk && c.ExpectedCallbackManifestDigest != b.callbackSHA {
			continue
		}
		a, err := b.decode()
		if err != nil || selected.VersionCode != 0 || !a.matchesProfile(c) {
			return SocialM1QAAndroidCandidate{}, ErrSocialM1QAProfileInvalid
		}
		selected = a
	}
	if selected.VersionCode == 0 {
		return selected, ErrSocialM1QAProfileNotConfigured
	}
	return selected, nil
}

// The v1 digest encoding also serves older release tooling. The live startup
// path requires a known Android pair for every non-legacy hash selection.
func socialM1QAStartupAndroid(c SocialM1QATrustedProfileConfig, pin string) (SocialM1QAAndroidCandidate, error) {
	if !socialM1QASelectedRelease(c, pin) {
		return SocialM1QAAndroidCandidate{}, ErrSocialM1QAProfileInvalid
	}
	if pin == "legacy-p02r10" {
		return SocialM1QAAndroidCandidate{}, nil
	}
	return SocialM1QAAndroidForProfile(c)
}

// SocialM1QAReleaseDigestForVersion reuses server-release.v1 without changing
// the linked pin. Registry bytes are still verified by the live profile owner.
func SocialM1QAReleaseDigestForVersion(code int, registryDigest string) (string, error) {
	a, err := SocialM1QAAndroidCandidateForVersion(code)
	if err != nil {
		return "", err
	}
	return socialM1QAReleaseDigest(SocialM1QATrustedProfileConfig{
		ExpectedRegistryDigest: registryDigest, ExpectedTargetArtifactDigest: a.TargetArtifactDigest,
		ExpectedCertificateDigest: a.CertificateDigest, ExpectedCallbackManifestDigest: a.CallbackManifestDigest,
		ExpectedAssetLinksDigest: a.AssetLinksFileSHA256,
	})
}
