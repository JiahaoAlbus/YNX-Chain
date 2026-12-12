package centralbrowserfamily

// The server release process may link ONE approved release digest with -X.
// Existing deployments built without an override retain their exact source
// selection. No runtime input (including the startup file) can set this pin.
// The caller must still verify the signed profile, Root, time and live owner.
var socialM1QAReleasePin = "legacy-p02r10"

func socialM1QASelectedRelease(c SocialM1QATrustedProfileConfig, pin string) bool {
	if pin == "legacy-p02r10" {
		return socialM1QASelectedArtifact(c.ExpectedTargetArtifactDigest, c.ExpectedCallbackManifestDigest)
	}
	if !m1hash(pin) {
		return false
	}
	// A known APK or callback locks the entire Android tuple. The generic
	// serializer still handles other families; live admission is stricter.
	if _, err := SocialM1QAAndroidForProfile(c); err != nil && err != ErrSocialM1QAProfileNotConfigured {
		return false
	}
	got, err := socialM1QAReleaseDigest(c)
	return err == nil && got == pin
}

// The offline release check and the actual startup selector share one encoding.
func socialM1QAReleaseDigest(c SocialM1QATrustedProfileConfig) (string, error) {
	fields := map[string]string{
		"targetArtifactDigest":   c.ExpectedTargetArtifactDigest,
		"certificateDigest":      c.ExpectedCertificateDigest,
		"callbackManifestDigest": c.ExpectedCallbackManifestDigest,
		"assetLinksDigest":       c.ExpectedAssetLinksDigest,
		"registryDigest":         c.ExpectedRegistryDigest,
	}
	for _, value := range fields {
		if !m1hash(value) {
			return "", ErrSocialM1QAProfileNotConfigured
		}
	}
	fields["schema"] = "ynx.social.m1qa.server-release.v1"
	fields["packageId"] = "com.ynx.social.m1qa"
	raw, err := m1canonical(fields)
	if err != nil {
		return "", err
	}
	return m1sha(raw), nil
}
