//go:build linux || darwin

package centralbrowserfamily

import _ "embed"

// Immutable output of derive_m1qa_callback.cjs for the installed QA14 R3.
// These public bytes select a build only. They grant no trust or registration.
//
//go:embed qa14/CANDIDATE.json
var qa14Candidate []byte

//go:embed qa14/QA14_CALLBACK_MANIFEST.json
var qa14Callback []byte

const (
	qa14CandidateSHA = "174c1c6501b0ac8fe04aad3bff7d756235817b7de33c9e9fe52c9d7d75323dab"
	qa14CallbackSHA  = "a22e98c299527bc86504ba79a025e934b35546b413e357342ec7ec37d42109a1"
	qa14APK          = "4a87dc9fc7488aab754c51cd345faaa761a47b478eca1c35de079f58e79c6ba4"
	qa14Package      = "com.ynx.social.m1qa"
	qa14Version      = "1.0.12-INCOMPLETE-QA-P02R25-R3"
	qa14Signer       = "d4e562610ecb4e304fa00ee07e7adae7da862ce108bda7bdfe933c28831f154e"
)

// SocialM1QAAndroidCandidate contains only public, build-time Android facts.
type SocialM1QAAndroidCandidate struct {
	PackageID              string `json:"packageId"`
	VersionCode            int    `json:"versionCode"`
	VersionName            string `json:"versionName"`
	TargetArtifactDigest   string `json:"targetArtifactDigest"`
	CertificateDigest      string `json:"certificateDigest"`
	CallbackManifestDigest string `json:"callbackManifestDigest"`
	AssetLinksFileSHA256   string `json:"assetLinksFileSha256"`
	PackagedManifestSHA256 string `json:"packagedManifestSha256"`
	AndroidDomainVerified  string `json:"androidDomainVerified"`
	Status                 string `json:"status"`
}

func SocialM1QA14AndroidCandidate() (SocialM1QAAndroidCandidate, error) {
	return qa14AndroidCandidate(qa14Candidate, qa14Callback)
}

func qa14AndroidCandidate(candidate, callback []byte) (SocialM1QAAndroidCandidate, error) {
	b := qa14Build()
	b.candidate, b.callback = candidate, callback
	return b.decode()
}

// SocialM1QA14ReleaseDigest computes the existing server-release.v1 selector
// for review. A digest cannot activate the server or make a profile current.
func SocialM1QA14ReleaseDigest(registryDigest string) (string, error) {
	return SocialM1QAReleaseDigestForVersion(14, registryDigest)
}
