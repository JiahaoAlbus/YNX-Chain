package centralbrowserfamily

import (
	"fmt"
	"strings"
	"testing"
)

func TestM1QAReleaseSelectsExactlyOneCompleteSet(t *testing.T) {
	c := socialCurrentProfilePartialConfig(t, false)
	old := c
	c.ExpectedTargetArtifactDigest = m1sha([]byte("public newer package"))
	c.ExpectedCallbackManifestDigest = m1sha([]byte("public newer callback"))
	// Independent serialization, including order and no trailing newline.
	pin := m1sha([]byte(fmt.Sprintf(`{"assetLinksDigest":%q,"callbackManifestDigest":%q,"certificateDigest":%q,"packageId":"com.ynx.social.m1qa","registryDigest":%q,"schema":"ynx.social.m1qa.server-release.v1","targetArtifactDigest":%q}`,
		c.ExpectedAssetLinksDigest, c.ExpectedCallbackManifestDigest, c.ExpectedCertificateDigest, c.ExpectedRegistryDigest, c.ExpectedTargetArtifactDigest)))
	if !socialM1QASelectedRelease(c, pin) || socialM1QASelectedRelease(old, pin) ||
		socialM1QASelectedRelease(c, "legacy-p02r10") || !socialM1QASelectedRelease(old, "legacy-p02r10") {
		t.Fatal("release selection mismatch")
	}
	for _, wrong := range []string{"", pin[:63], pin + "\n", strings.ToUpper(pin), "unrecognized"} {
		if socialM1QASelectedRelease(c, wrong) || socialM1QASelectedRelease(old, wrong) {
			t.Fatal("invalid release pin fell back to another deployment")
		}
	}
	for i := 0; i < 5; i++ {
		other := c
		parts := []*string{&other.ExpectedRegistryDigest, &other.ExpectedTargetArtifactDigest, &other.ExpectedCertificateDigest, &other.ExpectedCallbackManifestDigest, &other.ExpectedAssetLinksDigest}
		*parts[i] = m1sha([]byte("different"))
		if socialM1QASelectedRelease(other, pin) {
			t.Fatalf("field %d was not bound", i)
		}
	}
}
