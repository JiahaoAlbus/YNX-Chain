//go:build linux || darwin

package centralbrowserfamily

import (
	"context"
	"os"
)

func (b SocialM1QAProfileBinding) matchesRegistration(id string, revision int64, registryDigest string) bool {
	return m1token(id) && revision > 0 && revision <= 9007199254740991 &&
		b.RegistrationID == id && b.Revision == revision &&
		m1hash(registryDigest) && b.RegistryDigest == registryDigest
}

// Both packaging versions use the original QA14 sidecar contract.
// Exact public registry digest preimage supplied by the original issuer.
// No new key in the signed-off startup config, no path from the request.
// This service consumes a digest, not a new registry schema. Do not decode,
// normalize, reserialize or synthesize registration rows from the profile.
func qa14HoldRegistry(c SocialM1QATrustedProfileConfig) ([]*socialM1QAHeldFile, error) {
	path := c.ProfilePath + ".registry"
	if c.ProfilePath == "" || path == c.RootPath || !m1hash(c.ExpectedRegistryDigest) {
		return nil, ErrSocialM1QAProfileInvalid
	}
	// Size is only a bounded read hint. m1holdOwned checks the opened inode,
	// contents, digest and every ancestor, including after each clock call.
	info, err := os.Lstat(path)
	if err != nil || !m1safeInfo(info, false) || info.Size() < 1 || info.Size() > 16384 {
		return nil, ErrSocialM1QAProfileInvalid
	}
	held, _, err := m1holdOwned(path, c.ExpectedRegistryDigest, info.Size())
	if err != nil {
		return held, err
	}
	if !os.SameFile(info, held[len(held)-1].info) {
		return held, ErrSocialM1QAProfileInvalid
	}
	return held, nil
}

// SocialM1QARegistrationVersion is a non-authorizing version inventory.
// It intentionally contains no paths, key material, signatures or handles.
type SocialM1QARegistrationVersion struct {
	Schema         string                     `json:"schema"`
	Android        SocialM1QAAndroidCandidate `json:"android"`
	RootDigest     string                     `json:"rootDigest"`
	ProfileDigest  string                     `json:"profileDigest"`
	RegistryDigest string                     `json:"registryDigest"`
	RegistryBytes  int64                      `json:"registryBytes"`
	RegistrationID string                     `json:"registrationId"`
	Revision       int64                      `json:"revision"`
	IssuedAtMs     int64                      `json:"issuedAtMs"`
	ExpiresAtMs    int64                      `json:"expiresAtMs"`
	ReleaseDigest  string                     `json:"releaseDigest"`
}

// RegistrationVersion compares an independently expected ID and exact revision
// with the signed body held by this owner. It never upgrades or opens a file.
func (p *SocialM1QATrustedProfile) RegistrationVersion(ctx context.Context, id string, revision int64) (SocialM1QARegistrationVersion, error) {
	var zero SocialM1QARegistrationVersion
	if !m1token(id) || revision < 1 || revision > 9007199254740991 {
		return zero, ErrSocialM1QAProfileInvalid
	}
	if err := p.Current(ctx); err != nil {
		return zero, err
	}
	if err := p.enter(); err != nil {
		return zero, err
	}
	b, c, a := p.binding, p.config, p.android
	var size int64
	if len(p.files) > 0 {
		h := p.files[len(p.files)-1]
		if h.path == c.ProfilePath+".registry" && h.digest == c.ExpectedRegistryDigest {
			size = h.size
		}
	}
	p.leave()
	selected, err := socialM1QAStartupAndroid(c, socialM1QAReleasePin)
	if err != nil || size < 1 || selected.VersionCode == 0 || selected != a ||
		!b.matchesRegistration(id, revision, c.ExpectedRegistryDigest) {
		return zero, ErrSocialM1QAProfileInvalid
	}
	if err := p.Current(ctx); err != nil {
		return zero, err
	}
	return SocialM1QARegistrationVersion{
		Schema: "ynx.social.m1qa.registration-version.v1", Android: a, RootDigest: c.RootDigest,
		ProfileDigest: c.ProfileDigest, RegistryDigest: b.RegistryDigest, RegistryBytes: size,
		RegistrationID: b.RegistrationID, Revision: b.Revision, IssuedAtMs: b.IssuedAtMs,
		ExpiresAtMs: b.ExpiresAtMs, ReleaseDigest: socialM1QAReleasePin,
	}, nil
}
