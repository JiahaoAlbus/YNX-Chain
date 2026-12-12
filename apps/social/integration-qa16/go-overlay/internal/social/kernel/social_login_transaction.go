//go:build linux || darwin

package kernel

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/url"
	"strings"
	"time"
)

const (
	SocialLoginIssuer          = "https://wallet-auth.ynxweb4.com"
	SocialLoginClient          = "ynx-social-v1-sso-v1"
	SocialLoginOrigin          = "https://social.ynxweb4.com"
	SocialLoginRedirect        = "https://social.ynxweb4.com/sso/callback"
	SocialLoginAudience        = "ynx:social:identity"
	SocialLoginScope           = "identity:read"
	SocialLoginFamilyPath      = "/v2/browser-sessions/token-family"
	socialLoginLifetime        = 5 * time.Minute // Local transaction budget, not a Central lease.
	socialLoginMaxTransactions = 64
	socialLoginMaxEvents       = 1024
	socialLoginMaxRecord       = 16384
	socialLoginMaxFile         = 16 * 1024 * 1024
)

var (
	ErrSocialLoginUnavailable = errors.New("Social finite login custody unavailable")
	ErrSocialLoginInvalid     = errors.New("Social finite login input rejected")
	ErrSocialLoginBinding     = errors.New("Social finite login binding rejected")
	ErrSocialLoginConflict    = errors.New("Social finite login original transaction conflicts")
	ErrSocialLoginExpired     = errors.New("Social finite login transaction expired")
	ErrSocialLoginClosed      = errors.New("Social finite login transaction closed")
	ErrSocialLoginUnknown     = errors.New("Social finite login outcome unknown; retain original transaction")
	ErrSocialLoginCorrupt     = errors.New("Social finite login sealed store rejected")
	ErrSocialLoginServerOnly  = errors.New("Social finite login material is server-only")
)

type SocialLoginIntent string

const (
	SocialLoginIntentA SocialLoginIntent = "A"
	SocialLoginIntentB SocialLoginIntent = "B"
	SocialLoginIntentC SocialLoginIntent = "C"
	SocialLoginIntentD SocialLoginIntent = "D"
)

type SocialLoginPhase string

const (
	SocialLoginAwaitCallback     SocialLoginPhase = "AWAIT_CALLBACK"
	SocialLoginCodeBound         SocialLoginPhase = "CODE_BOUND"
	SocialLoginCallbackDenied    SocialLoginPhase = "CALLBACK_DENIED"
	SocialLoginRedemptionPending SocialLoginPhase = "REDEMPTION_PENDING_OR_UNKNOWN"
	SocialLoginFamilyCaptured    SocialLoginPhase = "FAMILY_RESPONSE_CAPTURED_UNVERIFIED"
	SocialLoginCancelled         SocialLoginPhase = "CANCELLED"
)

type SocialLoginView struct {
	Intent    SocialLoginIntent
	Phase     SocialLoginPhase
	ExpiresAt time.Time
}

// Never JSON-encode this object into a browser response. Main sets the binding
// as an exact-host Secure/HttpOnly cookie and sends only AuthorizeURL as Location.
type SocialLoginStart struct {
	id, binding, authorize string
	view                   SocialLoginView
}

func (v SocialLoginStart) TransactionID() string      { return v.id }
func (v SocialLoginStart) CookieBinding() string      { return v.binding }
func (v SocialLoginStart) AuthorizeURL() string       { return v.authorize }
func (v SocialLoginStart) View() SocialLoginView      { return v.view }
func (SocialLoginStart) String() string               { return "SocialLoginStart[server-only]" }
func (SocialLoginStart) GoString() string             { return "SocialLoginStart[server-only]" }
func (SocialLoginStart) MarshalJSON() ([]byte, error) { return nil, ErrSocialLoginServerOnly }

// This is an immutable request descriptor, not a signed backend proof. The
// provisioned confidential backend must sign the exact body digest before POST.
type SocialLoginRedemption struct {
	body      []byte
	requestID string
	intent    SocialLoginIntent
	profile   socialLoginProfile
}
type SocialLoginBackendProofInput struct{ Issuer, Audience, ClientID, Method, Path, BodySHA256 string }

func (v SocialLoginRedemption) BackendProofInput() SocialLoginBackendProofInput {
	return SocialLoginBackendProofInput{SocialLoginIssuer, SocialLoginIssuer + "/v2/browser-sessions", v.profile.client(), "POST", SocialLoginFamilyPath, v.BodySHA256()}
}

func (v SocialLoginRedemption) ServerBody() []byte        { return bytes.Clone(v.body) }
func (v SocialLoginRedemption) RequestID() string         { return v.requestID }
func (v SocialLoginRedemption) Intent() SocialLoginIntent { return v.intent }
func (SocialLoginRedemption) Endpoint() string            { return SocialLoginIssuer + SocialLoginFamilyPath }
func (v SocialLoginRedemption) BodySHA256() string {
	h := sha256.Sum256(v.body)
	return hex.EncodeToString(h[:])
}
func (SocialLoginRedemption) String() string               { return "SocialLoginRedemption[server-only]" }
func (SocialLoginRedemption) GoString() string             { return "SocialLoginRedemption[server-only]" }
func (SocialLoginRedemption) MarshalJSON() ([]byte, error) { return nil, ErrSocialLoginServerOnly }

// This sealed record contains secrets. No plaintext journal or exported record
// factory exists. A family response is a candidate for Main's actual validation,
// never ACCOUNT_BOUND, a native device grant, or permission to perform A/B/C/D.
type socialLoginRecord struct {
	Version        uint64            `json:"version"`
	ID             string            `json:"id"`
	State          string            `json:"state"`
	Verifier       string            `json:"verifier"`
	RequestID      string            `json:"requestId"`
	BrowserBinding string            `json:"browserBinding,omitempty"`
	BrowserHash    string            `json:"browserHash"`
	Intent         SocialLoginIntent `json:"intent"`
	Created        int64             `json:"created"`
	Deadline       int64             `json:"deadline"`
	Observed       int64             `json:"observed"`
	Phase          SocialLoginPhase  `json:"phase"`
	Code           string            `json:"code"`
	CallbackError  string            `json:"callbackError"`
	Family         []byte            `json:"family"`
	ProfileBinding string            `json:"profileBinding,omitempty"`
	// SHA256 of the Native-only 32-byte random original START correlation key.
	// It is sealed with the same intent/profile/PKCE/cookie record, NOT authority.
	// Empty preserves old records; never attach a key to an existing attempt.
	OriginalStartKeyHash string `json:"originalStartKeyHash,omitempty"`
}

func socialLoginToken(v string) bool {
	if len(v) != 43 {
		return false
	}
	b, err := base64.RawURLEncoding.DecodeString(v)
	return err == nil && len(b) == 32 && base64.RawURLEncoding.EncodeToString(b) == v
}
func socialLoginRandom() (string, error) {
	var b [32]byte
	if _, err := io.ReadFull(rand.Reader, b[:]); err != nil {
		return "", ErrSocialLoginUnavailable
	}
	return base64.RawURLEncoding.EncodeToString(b[:]), nil
}
func socialLoginHash(v string) string { h := sha256.Sum256([]byte(v)); return hex.EncodeToString(h[:]) }
func socialLoginIntentValid(v SocialLoginIntent) bool {
	return v == SocialLoginIntentA || v == SocialLoginIntentB || v == SocialLoginIntentC || v == SocialLoginIntentD
}
func socialLoginView(r socialLoginRecord) SocialLoginView {
	return SocialLoginView{r.Intent, r.Phase, time.UnixMilli(r.Deadline)}
}
func socialLoginAuthorizeForProfile(r socialLoginRecord, profile socialLoginProfile) string {
	h := sha256.Sum256([]byte(r.Verifier))
	q := url.Values{"clientId": {profile.client()}, "origin": {SocialLoginOrigin}, "redirectUri": {profile.redirect()}, "state": {r.State}, "codeChallenge": {base64.RawURLEncoding.EncodeToString(h[:])}, "codeChallengeMethod": {"S256"}}
	return SocialLoginIssuer + "/v2/browser-sessions/authorize?" + q.Encode()
}
func (s *SocialLoginTransactions) Begin(ctx context.Context, intent SocialLoginIntent) (SocialLoginStart, error) {
	return s.beginOriginal(ctx, intent, "")
}

// BeginOriginal is once-only. Duplicate keys never create, refresh or return a
// second attempt. Only ObserveOriginalStart may read the already durable one.
func (s *SocialLoginTransactions) BeginOriginal(ctx context.Context, intent SocialLoginIntent, privateStartKey string) (SocialLoginStart, error) {
	if s == nil || ctx == nil {
		return SocialLoginStart{}, ErrSocialLoginUnavailable
	}
	if !socialLoginToken(privateStartKey) {
		return SocialLoginStart{}, ErrSocialLoginInvalid
	}
	return s.beginOriginal(ctx, intent, socialLoginHash(privateStartKey))
}

func (s *SocialLoginTransactions) beginOriginal(ctx context.Context, intent SocialLoginIntent, keyHash string) (SocialLoginStart, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now, err := s.current(ctx)
	if err != nil {
		return SocialLoginStart{}, err
	}
	if s.reservedLogin("", keyHash) {
		return SocialLoginStart{}, ErrSocialLoginConflict
	}
	if !socialLoginIntentValid(intent) || len(s.records)+len(s.priorStarts) >= socialLoginMaxTransactions {
		return SocialLoginStart{}, ErrSocialLoginInvalid
	}
	if keyHash != "" {
		for _, original := range s.records {
			if subtle.ConstantTimeCompare([]byte(original.OriginalStartKeyHash), []byte(keyHash)) == 1 {
				return SocialLoginStart{}, ErrSocialLoginConflict
			}
		}
	}
	var values [5]string
	for i := range values {
		values[i], err = socialLoginRandom()
		if err != nil {
			return SocialLoginStart{}, err
		}
	}
	r := socialLoginRecord{Version: 1, ID: values[0], State: values[1], Verifier: values[2], RequestID: values[3], BrowserBinding: values[4], BrowserHash: socialLoginHash(values[4]), Intent: intent, Created: now, Deadline: now + socialLoginLifetime.Milliseconds(), Observed: now, Phase: SocialLoginAwaitCallback, ProfileBinding: s.registration}
	r.OriginalStartKeyHash = keyHash
	if _, exists := s.records[r.ID]; exists || s.reservedLogin(r.ID, keyHash) {
		return SocialLoginStart{}, ErrSocialLoginConflict
	}
	custody := SocialLoginStart{r.ID, values[4], "", socialLoginView(r)}
	if err := s.persist(ctx, r); err != nil {
		return custody, err
	}
	if err := s.checkReturn(ctx, r); err != nil {
		return custody, err
	}
	return SocialLoginStart{r.ID, values[4], socialLoginAuthorizeForProfile(r, s.profile), socialLoginView(r)}, nil
}
func (s *SocialLoginTransactions) bound(ctx context.Context, id, binding string) (socialLoginRecord, int64, error) {
	now, err := s.current(ctx)
	if err != nil {
		return socialLoginRecord{}, 0, err
	}
	if !socialLoginToken(id) || !socialLoginToken(binding) {
		return socialLoginRecord{}, 0, ErrSocialLoginBinding
	}
	r, ok := s.records[id]
	if !ok || subtle.ConstantTimeCompare([]byte(r.BrowserHash), []byte(socialLoginHash(binding))) != 1 {
		return socialLoginRecord{}, 0, ErrSocialLoginBinding
	}
	return r, now, nil
}

func socialLoginActive(r socialLoginRecord, now int64) error {
	if r.Phase == SocialLoginCancelled || r.Phase == SocialLoginCallbackDenied {
		return ErrSocialLoginClosed
	}
	if now >= r.Deadline {
		return ErrSocialLoginExpired
	}
	return nil
}
func (s *SocialLoginTransactions) View(ctx context.Context, id, binding string) (SocialLoginView, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, now, err := s.bound(ctx, id, binding)
	if err != nil {
		return SocialLoginView{}, err
	}
	return socialLoginView(r), socialLoginActive(r, now)
}
func socialLoginCallbackForProfile(raw string, profile socialLoginProfile) (state, code, denial string, err error) {
	if len(raw) > 2048 || strings.Contains(raw, "#") {
		return "", "", "", ErrSocialLoginInvalid
	}
	u, e := url.Parse(raw)
	if e != nil || u.Scheme != "https" || u.Host != "social.ynxweb4.com" || u.Path != profile.callback() || u.RawPath != "" || u.User != nil || u.Opaque != "" || u.Fragment != "" {
		return "", "", "", ErrSocialLoginInvalid
	}
	q, e := url.ParseQuery(u.RawQuery)
	if e != nil || len(q) != 2 {
		return "", "", "", ErrSocialLoginInvalid
	}
	for k, v := range q {
		if len(v) != 1 || (k != "state" && k != "code" && k != "error") {
			return "", "", "", ErrSocialLoginInvalid
		}
	}
	state = q.Get("state")
	if !socialLoginToken(state) {
		return "", "", "", ErrSocialLoginInvalid
	}
	if v, ok := q["code"]; ok {
		if !socialLoginToken(v[0]) {
			return "", "", "", ErrSocialLoginInvalid
		}
		return state, v[0], "", nil
	}
	denial = q.Get("error")
	if denial != "access_denied" && denial != "login_required" {
		return "", "", "", ErrSocialLoginInvalid
	}
	return state, "", denial, nil
}
func (s *SocialLoginTransactions) BindCallback(ctx context.Context, id, binding, callbackURL string) (SocialLoginView, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, now, err := s.bound(ctx, id, binding)
	if err != nil {
		return SocialLoginView{}, err
	}
	state, code, denial, err := socialLoginCallbackForProfile(callbackURL, s.profile)
	if err != nil {
		return SocialLoginView{}, err
	}
	if subtle.ConstantTimeCompare([]byte(state), []byte(r.State)) != 1 {
		return SocialLoginView{}, ErrSocialLoginBinding
	}
	if now >= r.Deadline {
		return SocialLoginView{}, ErrSocialLoginExpired
	}
	if r.Phase == SocialLoginCancelled {
		return SocialLoginView{}, ErrSocialLoginClosed
	}
	if r.Phase != SocialLoginAwaitCallback {
		if r.Code == code && r.CallbackError == denial {
			return s.checkedView(ctx, r)
		}
		return SocialLoginView{}, ErrSocialLoginConflict
	}
	r.Code = code
	r.CallbackError = denial
	r.Phase = SocialLoginCodeBound
	if denial != "" {
		r.Phase = SocialLoginCallbackDenied
	}
	r.Version++
	r.Observed = now
	if err := s.persist(ctx, r); err != nil {
		return SocialLoginView{}, err
	}
	return s.checkedView(ctx, r)
}
func socialLoginBodyForProfile(r socialLoginRecord, profile socialLoginProfile) []byte {

	body := struct {
		ClientID     string `json:"clientId"`
		Code         string `json:"code"`
		CodeVerifier string `json:"codeVerifier"`
		Origin       string `json:"origin"`
		RedirectURI  string `json:"redirectUri"`
		RequestID    string `json:"requestId"`
		State        string `json:"state"`
	}{profile.client(), r.Code, r.Verifier, SocialLoginOrigin, profile.redirect(), r.RequestID, r.State}
	b, _ := json.Marshal(body)
	return b
}

func (s *SocialLoginTransactions) PrepareRedemption(ctx context.Context, id, binding string) (SocialLoginRedemption, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, now, err := s.bound(ctx, id, binding)
	if err != nil {
		return SocialLoginRedemption{}, err
	}
	if err := socialLoginActive(r, now); err != nil {
		return SocialLoginRedemption{}, err
	}
	if r.Phase != SocialLoginCodeBound && r.Phase != SocialLoginRedemptionPending {
		return SocialLoginRedemption{}, ErrSocialLoginConflict
	}
	if r.Phase == SocialLoginCodeBound {
		r.Phase = SocialLoginRedemptionPending
		r.Version++
		r.Observed = now
		if err := s.persist(ctx, r); err != nil {
			return SocialLoginRedemption{}, err
		}
	}
	if err := s.checkReturn(ctx, r); err != nil {
		return SocialLoginRedemption{}, err
	}
	return SocialLoginRedemption{socialLoginBodyForProfile(r, s.profile), r.RequestID, r.Intent, s.profile}, nil
}

func (s *SocialLoginTransactions) ObserveUnknownRedemption(ctx context.Context, id, binding string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, _, err := s.bound(ctx, id, binding)
	if err != nil {
		return err
	}
	if r.Phase != SocialLoginRedemptionPending {
		return ErrSocialLoginConflict
	}
	return ErrSocialLoginUnknown
}

func (s *SocialLoginTransactions) CaptureFamilyCandidate(ctx context.Context, id, binding string, body []byte) (SocialLoginView, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, now, err := s.bound(ctx, id, binding)
	if err != nil {
		return SocialLoginView{}, err
	}
	if !socialLoginFamilyShape(body) {
		return SocialLoginView{}, ErrSocialLoginInvalid
	}
	if err := socialLoginActive(r, now); err != nil {
		return SocialLoginView{}, err
	}
	if r.Phase == SocialLoginFamilyCaptured {
		if bytes.Equal(r.Family, body) {
			return s.checkedView(ctx, r)
		}
		return SocialLoginView{}, ErrSocialLoginConflict
	}
	if r.Phase != SocialLoginRedemptionPending {
		return SocialLoginView{}, ErrSocialLoginConflict
	}
	r.Family = bytes.Clone(body)
	r.Phase = SocialLoginFamilyCaptured
	r.Version++
	r.Observed = now
	if err := s.persist(ctx, r); err != nil {
		return SocialLoginView{}, err
	}
	return s.checkedView(ctx, r)
}

func (s *SocialLoginTransactions) ServerFamilyCandidate(ctx context.Context, id, binding string) ([]byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, now, err := s.bound(ctx, id, binding)
	if err != nil {
		return nil, err
	}
	if err := socialLoginActive(r, now); err != nil {
		return nil, err
	}
	if r.Phase != SocialLoginFamilyCaptured {
		return nil, ErrSocialLoginConflict
	}
	return bytes.Clone(r.Family), nil
}

func (s *SocialLoginTransactions) Cancel(ctx context.Context, id, binding string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, now, err := s.bound(ctx, id, binding)
	if err != nil {
		return err
	}
	if r.Phase == SocialLoginCancelled {
		return nil
	}
	r.Phase = SocialLoginCancelled
	r.Version++
	r.Observed = now
	return s.persist(ctx, r)
}

// Every string here is fixed ASCII or a canonical base64url token, so Go
// encoding exactly matches the shared recursively key-sorted canonical JSON.

// Persist the original intention before any HTTP effect. Both a first send and
// every uncertain retry return the SAME requestId/verifier/code/state/body.
// No legacy /token fallback, network send or proof signing is performed here.

// Transport errors leave the durable REDEMPTION_PENDING_OR_UNKNOWN record
// unchanged. Caller retries PrepareRedemption, never Begin/new IDs for that code.

// Capture only a bounded JSON family RESPONSE CANDIDATE. Its presence is not
// verified account binding. Main must use the genuine fixed TLS/backend-proof
// route and validate the actual identity/profile/current account/logout fence.

// Server-only custody handoff. Never forward this to JS/native device admission.

// Main must durably Cancel the original transaction on account switch/logout
// before installing a replacement browser cookie; late results then cannot land.
// This local fence does not revoke a possibly created Central finite family.

func socialLoginObject(body []byte, names ...string) (map[string]json.RawMessage, bool) {
	if len(body) == 0 || len(body) > 8192 {
		return nil, false
	}
	d := json.NewDecoder(bytes.NewReader(body))
	token, err := d.Token()
	if err != nil || token != json.Delim('{') {
		return nil, false
	}
	allowed := make(map[string]bool, len(names))
	for _, n := range names {
		allowed[n] = true
	}
	out := make(map[string]json.RawMessage, len(names))
	for d.More() {
		k, err := d.Token()
		name, ok := k.(string)
		if err != nil || !ok || !allowed[name] {
			return nil, false
		}
		if _, exists := out[name]; exists {
			return nil, false
		}
		var v json.RawMessage
		if d.Decode(&v) != nil {
			return nil, false
		}
		out[name] = v
	}
	if token, err = d.Token(); err != nil || token != json.Delim('}') || d.Decode(new(any)) != io.EOF || len(out) != len(names) {
		return nil, false
	}
	return out, true
}
func socialLoginFamilyShape(body []byte) bool {
	top, ok := socialLoginObject(body, "grantToken", "expiresAt", "identity", "audience", "scopes", "approvedProfile", "approvedClientsDigest", "familyId", "familyEpoch", "refreshHandle", "absoluteExpiresAt", "idleExpiresAt")
	if !ok {
		return false
	}
	stringField := func(k string) string {
		var s string
		if json.Unmarshal(top[k], &s) != nil {
			return ""
		}
		return s
	}
	if stringField("audience") != SocialLoginAudience {
		return false
	}
	for _, k := range []string{"grantToken", "familyId", "refreshHandle"} {
		if !socialLoginToken(stringField(k)) {
			return false
		}
	}
	var scopes []string
	if json.Unmarshal(top["scopes"], &scopes) != nil || len(scopes) != 1 || scopes[0] != SocialLoginScope {
		return false
	}
	if !bytes.Equal(bytes.TrimSpace(top["familyEpoch"]), []byte("0")) {
		return false
	}
	var profile uint64
	if json.Unmarshal(top["approvedProfile"], &profile) != nil || profile == 0 || profile > 9007199254740991 {
		return false
	}
	digest := stringField("approvedClientsDigest")
	b, err := hex.DecodeString(digest)
	if err != nil || len(b) != 32 || hex.EncodeToString(b) != digest {
		return false
	}
	identity, ok := socialLoginObject(top["identity"], "subject", "account", "generation", "expiresAt")
	if !ok {
		return false
	}
	var subject, account, identityExpiry string
	var generation uint64
	if json.Unmarshal(identity["subject"], &subject) != nil || json.Unmarshal(identity["account"], &account) != nil || subject == "" || subject != account || len(subject) > 4096 || json.Unmarshal(identity["generation"], &generation) != nil || generation == 0 || generation > 9007199254740991 || json.Unmarshal(identity["expiresAt"], &identityExpiry) != nil {
		return false
	}
	parseTime := func(v string) (time.Time, bool) {
		t, e := time.Parse("2006-01-02T15:04:05.000Z", v)
		return t, e == nil && t.UTC().Format("2006-01-02T15:04:05.000Z") == v
	}
	access, a := parseTime(stringField("expiresAt"))
	idle, bok := parseTime(stringField("idleExpiresAt"))
	absolute, c := parseTime(stringField("absoluteExpiresAt"))
	_, d := parseTime(identityExpiry)
	return a && bok && c && d && identityExpiry == stringField("absoluteExpiresAt") && !access.After(idle) && !idle.After(absolute)
}

func (s *SocialLoginTransactions) checkReturn(ctx context.Context, r socialLoginRecord) error {
	now, err := s.current(ctx)
	if err != nil {
		return err
	}
	if now >= r.Deadline {
		return ErrSocialLoginExpired
	}
	return nil
}
func (s *SocialLoginTransactions) checkedView(ctx context.Context, r socialLoginRecord) (SocialLoginView, error) {
	if err := s.checkReturn(ctx, r); err != nil {
		return SocialLoginView{}, err
	}
	return socialLoginView(r), nil
}

func (s *SocialLoginTransactions) RecoverStarts(ctx context.Context) ([]SocialLoginStart, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.current(ctx); err != nil {
		return nil, err
	}
	out := make([]SocialLoginStart, 0, len(s.records))
	for _, r := range s.records {
		if r.BrowserBinding != "" {
			out = append(out, SocialLoginStart{r.ID, r.BrowserBinding, "", socialLoginView(r)})
		}
	}
	return out, nil
}

func (s *SocialLoginTransactions) ResumeStart(ctx context.Context, id, binding string) (SocialLoginStart, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, now, err := s.bound(ctx, id, binding)
	if err != nil {
		return SocialLoginStart{}, err
	}
	return s.resumeOriginalRecord(ctx, r, binding, now)
}

// ObserveOriginalStart is a read-only lookup in this SAME held sealed store.
// Missing is UNKNOWN, never "not sent" or permission to retry Begin. No token,
// cookie, PKCE, signature, record/event, owner or account is created here.
func (s *SocialLoginTransactions) ObserveOriginalStart(ctx context.Context, privateStartKey string) (SocialLoginStart, error) {
	if s == nil || ctx == nil {
		return SocialLoginStart{}, ErrSocialLoginUnavailable
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	now, err := s.current(ctx)
	if err != nil {
		return SocialLoginStart{}, err
	}
	if !socialLoginToken(privateStartKey) {
		return SocialLoginStart{}, ErrSocialLoginInvalid
	}
	keyHash := socialLoginHash(privateStartKey)
	var found socialLoginRecord
	matched := false
	for _, record := range s.records {
		if record.OriginalStartKeyHash != "" && subtle.ConstantTimeCompare([]byte(record.OriginalStartKeyHash), []byte(keyHash)) == 1 {
			if matched {
				return SocialLoginStart{}, s.latch(ErrSocialLoginCorrupt)
			}
			found, matched = record, true
		}
	}
	if !matched {
		return SocialLoginStart{}, ErrSocialLoginUnknown
	}
	if found.ProfileBinding != s.registration || found.BrowserBinding == "" {
		return SocialLoginStart{}, ErrSocialLoginUnknown
	}
	return s.resumeOriginalRecord(ctx, found, found.BrowserBinding, now)
}

func (s *SocialLoginTransactions) resumeOriginalRecord(ctx context.Context, r socialLoginRecord, binding string, now int64) (SocialLoginStart, error) {
	custody := SocialLoginStart{r.ID, binding, "", socialLoginView(r)}
	if err := socialLoginActive(r, now); err != nil {
		return custody, err
	}
	if r.Phase != SocialLoginAwaitCallback {
		return custody, ErrSocialLoginConflict
	}
	// Build DATA first, then the final clock/path fence before navigation escapes.
	url := socialLoginAuthorizeForProfile(r, s.profile)
	if err := s.checkReturn(ctx, r); err != nil {
		return custody, err
	}
	custody.authorize = url
	return custody, nil
}
func socialLoginAuthorize(r socialLoginRecord) string {
	return socialLoginAuthorizeForProfile(r, socialLoginProduction)
}
func socialLoginCallback(raw string) (state, code, denial string, err error) {
	return socialLoginCallbackForProfile(raw, socialLoginProduction)
}
func socialLoginBody(r socialLoginRecord) []byte {
	return socialLoginBodyForProfile(r, socialLoginProduction)
}

// Recheck after potentially blocked persistence before releasing any new output.

// RecoverStarts is a server-only custody inventory, including expired/cancelled
// attempts. It never returns an authorize URL or claims a remote effect absent.
// Persisted pre-repair records without a sealed binding cannot be reconstructed.

// ResumeStart releases only the original active, durable initial attempt.
// Recovery custody alone is not permission to publish an expired/uncertain URL.
