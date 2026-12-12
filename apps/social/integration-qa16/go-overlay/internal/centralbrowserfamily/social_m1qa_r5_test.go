//go:build linux || darwin

package centralbrowserfamily

import (
	"fmt"
	"testing"
)

func TestQA16R5PublicBinding(t *testing.T) {
	a, err := SocialM1QAAndroidCandidateForVersion(16)
	if err != nil {
		t.Fatal(err)
	}
	if a.PackageID != "com.ynx.social.m1qa" || a.VersionCode != 16 || a.VersionName != "1.0.12-INCOMPLETE-QA-P02R25-R5" ||
		a.TargetArtifactDigest != "0caab0c60c38c70e4a4394cad009d0ccecbe644fd4aca80d8f7a7f776540b7c2" ||
		a.CallbackManifestDigest != "ebe4b0caff71e525897b2cd44bfab390a50eb5e7f37dba3bfa58ac2724bd9a91" ||
		a.PackagedManifestSHA256 != "b758ecdb0e236a9325ca7ea47a50defc4509a85ea037efaf9915af41bf0e2f07" ||
		a.CertificateDigest != qa14Signer || a.AssetLinksFileSHA256 != "f8965a46e28dc2ab144cbd4f4f919742af60492988710dc5c8e754b647bcb825" {
		t.Fatal("QA16-1 public tuple mismatch")
	}
	// Existing malformed public files must not even be acquired by an
	// unconfigured build. No real profile or registry is used here.
	c := qa14NegativeInputs(t)
	c.ExpectedTargetArtifactDigest = a.TargetArtifactDigest
	c.ExpectedCallbackManifestDigest = a.CallbackManifestDigest
	if p, e := OpenSocialM1QATrustedProfile(c); e == nil || p != nil {
		t.Fatal("missing linked selection did not refuse R5")
	}
}

func TestQA16RejectCrossVersionPairings(t *testing.T) {
	for _, left := range []int{14, 15, 16} {
		for _, right := range []int{14, 15, 16} {
			if left == right {
				continue
			}
			t.Run(fmt.Sprintf("apk%d_callback%d", left, right), func(t *testing.T) {
				a, err := SocialM1QAAndroidCandidateForVersion(left)
				if err != nil {
					t.Fatal(err)
				}
				b, err := SocialM1QAAndroidCandidateForVersion(right)
				if err != nil {
					t.Fatal(err)
				}
				c := inspectionFields(a)
				// Compare public encodings only. No digest is linked or treated as approval.
				other, err := SocialM1QAReleaseDigestForVersion(right, c.ExpectedRegistryDigest)
				if err != nil {
					t.Fatal(err)
				}
				if _, err := socialM1QAStartupAndroid(c, other); err == nil {
					t.Fatal("foreign release selector accepted")
				}
				c.ExpectedCallbackManifestDigest = b.CallbackManifestDigest
				mixed, err := socialM1QAReleaseDigest(c)
				if err != nil {
					t.Fatal(err)
				}
				if _, err := SocialM1QAAndroidForProfile(c); err == nil {
					t.Fatal("cross-version metadata accepted")
				}
				if _, err := socialM1QAStartupAndroid(c, mixed); err == nil {
					t.Fatal("rehashed mixture accepted")
				}
			})
		}
	}
}
