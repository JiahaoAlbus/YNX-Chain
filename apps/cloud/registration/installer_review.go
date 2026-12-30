//go:build ide_installer_review

// Link only into the independent private reviewer, never a signer or cloudd.
package developerauthority

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"sync"
	"time"
)

const signerInstall = "ide-e11-signer-installation/v1"
const nativeRelease = "ide-e11-native-release/v1"

// Supplied by the admitted operator from independently held originals.
// Digest fields follow SDK R3 Registration and Subject. No self-reference
// to either decision is included in the signed subject.
type installerOriginals struct {
	Review                                                                                           [6][32]byte
	SourceCurrent, Scope, Project, Publisher, Issuer, LedgerCurrent                                  [32]byte
	SignerProfile, JournalIdentity, SDKPrefix, Overlay, OriginalGroup, PackagedGroup, InstalledImage [32]byte
	SourceID, InstanceID, InstallationID, OperationID, ReceiverRole, SubmitterPrincipal              [32]byte
	PublisherEpoch, IssuerEpoch                                                                      uint64
}

func (o installerOriginals) binding() ([32]byte, error) {
	var zero [32]byte
	if o.Publisher == o.Issuer {
		return zero, ErrDenied
	}
	r := sha256.New()
	r.Write([]byte("YNX-E11-INSTALL-REVIEW/v1\x00"))
	for _, v := range o.Review {
		if v == zero {
			return zero, ErrDenied
		}
		r.Write(v[:])
	}
	h := sha256.New()
	h.Write([]byte("YNX-E11-INSTALL-SUBJECT/v2\x00"))
	for _, v := range [21][32]byte{o.Review[0], [32]byte(r.Sum(nil)), o.SourceCurrent, o.Scope, o.Project, o.Publisher, o.Issuer, o.LedgerCurrent, o.SignerProfile, o.JournalIdentity, o.SDKPrefix, o.Overlay, o.OriginalGroup, o.PackagedGroup, o.InstalledImage, o.SourceID, o.InstanceID, o.InstallationID, o.OperationID, o.ReceiverRole, o.SubmitterPrincipal} {
		if v == zero {
			return zero, ErrDenied
		}
		h.Write(v[:])
	}
	for _, v := range []uint64{o.PublisherEpoch, o.IssuerEpoch} {
		h.Write(binary.BigEndian.AppendUint64(nil, v))
	}
	return [32]byte(h.Sum(nil)), nil
}

type installStatement struct {
	Purpose    string `json:"purpose"`
	Authority  string `json:"authority"`
	Policy     string `json:"policy"`
	Decision   string `json:"decision"`
	Revocation string `json:"revocation"`
	Submitter  string `json:"submitter"`
	Subject    string `json:"subjectSHA256"`
	Issued     int64  `json:"issuedAtMs"`
	Expires    int64  `json:"expiresAtMs"`
}
type installEnvelope struct {
	Statement   installStatement `json:"statement"`
	Certificate string           `json:"certificate"`
}
type installDecision struct {
	raw string
	// Pin and approved chain height from the separate operator, never the envelope.
	anchor string
	height uint64
}
type installReview struct {
	mu               sync.Mutex
	tx               *sql.Tx
	database, reader string
	originals        installerOriginals
	decisions        [2]installDecision
	selection        [2]reviewSelection
	floor, until     int64
	failed           bool
}

// Borrow the caller's authenticated read-only review transaction. The same
// transaction must remain live through the receiver's final publication.
// The receiver owns rollback/close even on partial acquisition.
func acquireInstallReview(ctx context.Context, tx *sql.Tx, database, reader string, o installerOriginals, d [2]installDecision) (*installReview, error) {
	if ctx == nil || ctx.Err() != nil || tx == nil || !text(database) || !text(reader) || d[0].raw == d[1].raw {
		return nil, ErrDenied
	}
	if _, ok := ctx.Deadline(); !ok {
		return nil, ErrDenied
	}
	if _, e := o.binding(); e != nil {
		return nil, e
	}
	var isolation string
	if e := tx.QueryRowContext(ctx, "SHOW transaction_isolation").Scan(&isolation); e != nil {
		return nil, ErrUnknown
	}
	if isolation != "read committed" {
		return nil, ErrDenied
	}
	h := &installReview{tx: tx, database: database, reader: reader, originals: o, decisions: d}
	for i, purpose := range []string{signerInstall, nativeRelease} {
		if len(d[i].raw) == 0 || len(d[i].raw) > 393216 || !approvalHex.MatchString(d[i].anchor) {
			return nil, ErrDenied
		}
		h.selection[i].digest = hash([]byte(d[i].raw))
		if err := h.selection[i].lock(ctx, tx, database, reader, purpose, hex.EncodeToString(o.OperationID[:])); err != nil {
			return nil, err
		}
	}
	if h.selection[0].revocation == h.selection[1].revocation {
		return nil, ErrDenied
	}
	if _, err := h.current(ctx, o); err != nil {
		return nil, err
	}
	return h, nil
}

func (h *installReview) read(ctx context.Context, i int, purpose string) (firstCurrent, error) {
	s := h.selection[i]
	c, err := scanReview(h.tx.QueryContext(ctx, currentReview, s.digest, h.database, h.reader, purpose, hex.EncodeToString(h.originals.OperationID[:])))
	if err != nil {
		return c, err
	}
	if !s.matches(c) || c.height < h.decisions[i].height || c.commitment(purpose) != h.decisions[i].anchor {
		return c, ErrDenied
	}
	return c, nil
}

// Always validate both purposes, including before returning the first view.
// A failed lease cannot become current again by refreshing caller data.
func (h *installReview) current(ctx context.Context, o installerOriginals) (out [2]installStatement, err error) {
	var empty [2]installStatement
	if h == nil {
		return empty, ErrDenied
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.failed || ctx == nil || ctx.Err() != nil || o != h.originals || h.tx == nil {
		h.failed = true
		return empty, ErrDenied
	}
	h.failed = true
	binding, e := o.binding()
	if e != nil {
		return empty, e
	}
	before := time.Now().UnixMilli()
	if before < h.floor {
		return empty, ErrDenied
	}
	var snapshots [2]firstCurrent
	for i, purpose := range []string{signerInstall, nativeRelease} {
		c, e := h.read(ctx, i, purpose)
		if e != nil {
			return empty, e
		}
		raw := h.decisions[i].raw
		var envelope installEnvelope
		if !deploymentV2Canonical([]byte(raw), &envelope) {
			return empty, ErrDenied
		}
		exact, e := originalIDEJSON(envelope)
		if e != nil || string(exact) != raw {
			return empty, ErrDenied
		}
		s := envelope.Statement
		if s.Purpose != purpose || !text(s.Policy) || !text(s.Decision) || s.Decision != c.decision || s.Policy != c.policy ||
			!validInstallDigest(s.Authority) || s.Authority != c.authority || s.Authority == s.Submitter ||
			!validInstallDigest(s.Revocation) || s.Revocation != c.revocation ||
			s.Submitter != c.submitter || s.Submitter != hex.EncodeToString(o.SubmitterPrincipal[:]) ||
			s.Subject != hex.EncodeToString(binding[:]) || s.Issued <= 0 || s.Issued > before || s.Expires <= before || c.until <= before ||
			!c.verify(purpose, envelope.Certificate, s) {
			return empty, ErrDenied
		}
		snapshots[i], out[i] = c, s
	}
	if !bytes.Equal(snapshots[0].chain, snapshots[1].chain) || out[0].Decision == out[1].Decision {
		return empty, ErrDenied
	}
	for i, purpose := range []string{signerInstall, nativeRelease} {
		c, e := h.read(ctx, i, purpose)
		if e != nil {
			return empty, e
		}
		if c.height < snapshots[i].height || c.until != snapshots[i].until || c.decision != out[i].Decision || c.submitter != out[i].Submitter {
			return empty, ErrDenied
		}
		h.decisions[i].height = c.height
	}
	now := time.Now().UnixMilli()
	if ctx.Err() != nil {
		return empty, errors.Join(ErrUnknown, ctx.Err())
	}
	if now < before {
		return empty, ErrDenied
	}
	for i, s := range out {
		if now >= s.Expires || now >= snapshots[i].until {
			return empty, ErrDenied
		}
	}
	// A review can outlive a database selection even when its signed
	// statement has a longer lifetime. Never extend this lease in place.
	cutoff := min(out[0].Expires, out[1].Expires, snapshots[0].until, snapshots[1].until)
	if h.until != 0 {
		cutoff = min(cutoff, h.until)
	}
	if now >= cutoff {
		return empty, ErrDenied
	}
	h.floor, h.until = now, cutoff
	h.failed = false
	return out, nil
}
func validInstallDigest(s string) bool {
	b, err := hex.DecodeString(s)
	return err == nil && len(b) == 32 && [32]byte(b) != [32]byte{} && hex.EncodeToString(b) == s
}
