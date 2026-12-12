//go:build linux || darwin

package kernel

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"github.com/JiahaoAlbus/YNX-Chain/internal/centralbrowserfamily"
	"log"
)

// Same concrete held source, not a DTO, boolean, callback or independent cache.
// Its checks are bounded current snapshots, never remote through-effect leases.
type socialM1QAProfileOwner struct {
	signer       *SocialLoginProtectedBackendSigner
	source       *centralbrowserfamily.SocialM1QATrustedProfile
	keyID        string
	public       []byte
	registration string
}

func (o *socialM1QAProfileOwner) current(ctx context.Context) error {
	if o == nil || o.source == nil {
		return centralbrowserfamily.ErrSocialM1QAProfileNotConfigured
	}
	if err := o.source.Current(ctx); err != nil {
		return err
	}
	return ctx.Err()
}
func (o *socialM1QAProfileOwner) authorize(ctx context.Context, path string) error {
	if o == nil || o.source == nil {
		return centralbrowserfamily.ErrSocialM1QAProfileNotConfigured
	}
	if err := o.source.AssertBackendProofRule(ctx, "POST", path, o.keyID, o.public); err != nil {
		return err
	}
	return ctx.Err()
}

// Public key/ID derive only from the actual immutable supplier. The protected
// signing capability remains separately owned; a signature is not first trust.
func NewSocialM1QALoginBackendSigner(source *centralbrowserfamily.SocialM1QATrustedProfile, capability SocialLoginProtectedEd25519) (*SocialLoginProtectedBackendSigner, error) {
	if source == nil {
		return nil, centralbrowserfamily.ErrSocialM1QAProfileNotConfigured
	}
	binding, err := source.Binding()
	if err != nil {
		return nil, err
	}
	keyID, public, err := source.BackendSignerPublic()
	if err != nil {
		return nil, err
	}
	if binding.ClientID != socialM1QAClient || binding.Origin != SocialLoginOrigin || binding.RedirectURI != socialLoginM1QA.redirect() || binding.APIMount != "/m1qa" || binding.Audience != SocialLoginAudience || len(binding.Scopes) != 1 || binding.Scopes[0] != SocialLoginScope {
		return nil, ErrSocialLoginBinding
	}
	// Private application record association; public metadata digest is NOT a
	// profile grant. Existing AEAD authenticates it with each original record.
	canonical, err := json.Marshal(struct {
		Version       string
		Binding       centralbrowserfamily.SocialM1QAProfileBinding
		BackendPublic []byte
	}{"ynx-social-m1qa-journal-binding/v1", binding, public})
	if err != nil {
		return nil, err
	}
	sum := sha256.Sum256(canonical)
	owner := &socialM1QAProfileOwner{source: source, keyID: keyID, public: public, registration: hex.EncodeToString(sum[:])}
	if err = owner.authorize(context.Background(), SocialLoginFamilyPath); err != nil {
		return nil, err
	}
	signer, err := newSocialLoginBackendSignerForProfile(keyID, public, capability, socialLoginM1QA)
	if err != nil {
		return nil, err
	}
	signer.m1qa = owner
	owner.signer = signer
	return signer, nil
}
func (s *SocialLoginProtectedBackendSigner) checkM1QAProof(ctx context.Context, path string) error {
	if s == nil || s.profile != socialLoginM1QA {
		return nil
	}
	return s.m1qa.authorize(ctx, path)
}
func (t *SocialLoginFamilyTransport) checkM1QATransport(ctx context.Context) error {
	if t == nil {
		return nil
	}
	if bound, ok := t.signer.(*SocialLoginProtectedBackendSigner); ok {
		return bound.checkM1QAProof(ctx, SocialLoginFamilyPath)
	}
	return nil
}
func openSocialLoginStoreForSigner(directory, key string, profile socialLoginProfile, signer SocialLoginBackendSigner) (*SocialLoginTransactions, error) {
	if profile == socialLoginProduction {
		return openSocialLoginTransactionsForProfile(directory, key, profile)
	}
	bound, ok := signer.(*SocialLoginProtectedBackendSigner)
	if !ok || bound.profile != socialLoginM1QA || bound.m1qa == nil {
		return nil, centralbrowserfamily.ErrSocialM1QAProfileNotConfigured
	}
	if err := bound.m1qa.current(context.Background()); err != nil {
		return nil, err
	}
	store, err := openLoginJournal(directory, key, profile, bound.m1qa.registration, socialM1QASealedPrefix)
	if store != nil {
		store.m1qa = bound.m1qa
	}
	return store, err
}
func (c *SocialLoginConsumer) m1qaCurrent(ctx context.Context) error {
	if c == nil || c.store == nil || c.store.profile != socialLoginM1QA {
		return nil
	}
	return c.store.m1qa.current(ctx)
}
func (c *SocialLoginConsumer) operation(ctx context.Context) (context.Context, func(), error) {
	if c == nil || c.store == nil || c.store.profile != socialLoginM1QA {
		return c.operationBase(ctx)
	}
	// Supplier rejects concurrent/reentrant checks. Reject a second admission
	// before it enters that source; never invalidate a source merely by racing
	// two HTTP requests. Local cancel/read/close remain on their original path.
	if !c.qaFlight.TryLock() {
		return nil, nil, ErrSocialLoginConflict
	}
	if err := c.m1qaCurrent(ctx); err != nil {
		c.qaFlight.Unlock()
		c.noticeM1QAProfileFailure(err)
		return nil, nil, err
	}
	op, done, err := c.operationBase(ctx)
	if err != nil {
		c.qaFlight.Unlock()
		return nil, nil, err
	}
	return op, func() { done(); c.qaFlight.Unlock() }, nil
}
func joinM1QAOutcome(original, current error) error {
	return errors.Join(original, current, ErrSocialLoginUnknown)
}

// Emit at most one fixed diagnostic per service-owned consumer. No request
// identifiers, raw errors, user data or credentials. This reports only a
// current-profile check before admission, never a terminal operation result.
func (c *SocialLoginConsumer) noticeM1QAProfileFailure(err error) {
	var code string
	switch err {
	case centralbrowserfamily.ErrSocialM1QAProfileInvalid:
		code = "M1QA_PROFILE_INVALID_BEFORE_ADMISSION"
	case centralbrowserfamily.ErrSocialM1QAProfileNotConfigured:
		code = "M1QA_PROFILE_NOT_CONFIGURED_BEFORE_ADMISSION"
	default:
		return
	}
	c.profileFailureNotice.Do(func() { log.Print(code) })
}
