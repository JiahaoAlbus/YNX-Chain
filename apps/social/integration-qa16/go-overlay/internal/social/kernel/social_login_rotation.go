//go:build linux || darwin

package kernel

import (
	"crypto/subtle"
	"encoding/hex"
	"strings"
)

// Optional release-time binding for a *single* sealed QA journal rollover.
// Format: old journal binding SHA256, a colon, then new journal binding SHA256.
// Neither value is an APK hash. Never derive the predecessor from an incoming
// request, from the journal itself, or by relaxing the live profile checks.
// The normal unpinned build continues to require exact single-realm history.
var socialM1QASealedPrefix string

func qaLoginPredecessor(pair, current string) (string, error) {
	if pair == "" {
		return "", nil
	}
	previous, next, ok := strings.Cut(pair, ":")
	if !ok || len(previous) != 64 || len(next) != 64 || previous == next || next != current {
		return "", ErrSocialLoginBinding
	}
	for _, h := range []string{previous, next} {
		raw, err := hex.DecodeString(h)
		if err != nil || hex.EncodeToString(raw) != h {
			return "", ErrSocialLoginBinding
		}
	}
	return previous, nil
}

// Only retain conflict checks in the successor's in-memory index. No cookies,
// PKCE, family material or account subjects escape from the archived generation.
type qaLoginReservation struct{ idHash, originalHash string }

func (s *SocialLoginTransactions) reservedLogin(id, keyHash string) bool {
	if len(s.priorStarts) == 0 {
		return false
	}
	idHash := socialLoginHash(id)
	for _, v := range s.priorStarts {
		if id != "" && subtle.ConstantTimeCompare([]byte(v.idHash), []byte(idHash)) == 1 ||
			keyHash != "" && subtle.ConstantTimeCompare([]byte(v.originalHash), []byte(keyHash)) == 1 {
			return true
		}
	}
	return false
}

func (s *SocialLoginTransactions) validateQAPrefixRecord(prior *SocialLoginTransactions, r socialLoginRecord) bool {
	if s.profile != socialLoginM1QA || prior == nil || len(s.records) != 0 || r.ProfileBinding != prior.registration {
		return false
	}
	prior.lastNow = s.lastNow
	if !prior.validNext(r) {
		return false
	}
	if r.Version == 1 {
		s.priorStarts = append(s.priorStarts, qaLoginReservation{socialLoginHash(r.ID), r.OriginalStartKeyHash})
	}
	prior.records[r.ID] = r
	return true
}
