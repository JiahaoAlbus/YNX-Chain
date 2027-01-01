//go:build ide_review_intake && ide_installer_review

// Private to the independent review host. No issuer, ledger login or signer.
package developerauthority

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/hex"
	"errors"
	"sync/atomic"
	"time"
)

// Values originate from the separately admitted review host. The submitted
// envelope cannot select the operation, expected statement, key or connection.
type reviewDesk struct {
	pool            *sql.DB
	database, login string
	observeOnly     bool
	used            atomic.Bool
}
type authorityChoice struct {
	pin   string
	floor uint64
}
type deskItem struct {
	purpose, authority, policy, decision, revocation, submitter, certificate, raw string
	issued, expires                                                               int64
	statement                                                                     any
	choice                                                                        authorityChoice
}

func (d *reviewDesk) publisher(ctx context.Context, expected firstStatement, key authorityChoice, pin OriginalVerifierFile) (result error) {
	var held heldDecisions
	defer held.release(&result)
	if e := held.acquire(ctx, d, pin); e != nil {
		return e
	}
	raw := held.raw[0]
	var e firstEnvelope
	if len(raw) == 0 || len(raw) > 393216 || !deploymentV2Canonical([]byte(raw), &e) || e.Statement != expected {
		return ErrDenied
	}
	exact, err := originalIDEJSON(e)
	s := expected
	if err != nil || string(exact) != raw || s.Purpose != firstPurpose || s.Ref.Kind != "publisher" ||
		!deploymentV2U64(s.Ref.Rev) || !deploymentV2U64(s.Epoch) || !validInstallDigest(s.Original) {
		return ErrDenied
	}
	for _, v := range []string{s.Source, s.Instance, s.Operation, s.Current, s.Role, s.Database, s.Ref.Realm, s.Ref.Tenant, s.Ref.ID} {
		if !text(v) {
			return ErrDenied
		}
	}
	slot, err := s.receiptSlot()
	if err != nil {
		return ErrDenied
	}
	return d.accept(ctx, &held, slot, []deskItem{{s.Purpose, s.Authority, s.Policy, s.Decision, s.Revocation, s.Submitter, e.Certificate, raw, s.Issued, s.Expires, s, key}})
}
func (d *reviewDesk) installation(ctx context.Context, o installerOriginals, expected [2]installStatement, keys [2]authorityChoice, pins [2]OriginalVerifierFile) (result error) {
	var held heldDecisions
	defer held.release(&result)
	if e := held.acquire(ctx, d, pins[:]...); e != nil {
		return e
	}
	raw := held.raw
	subject, err := o.binding()
	if err != nil || expected[0].Decision == expected[1].Decision || expected[0].Revocation == expected[1].Revocation {
		return ErrDenied
	}
	var items [2]deskItem
	for i, purpose := range []string{signerInstall, nativeRelease} {
		s := expected[i]
		var e installEnvelope
		if len(raw[i]) == 0 || len(raw[i]) > 393216 || !deploymentV2Canonical([]byte(raw[i]), &e) || e.Statement != s ||
			s.Purpose != purpose || s.Subject != hex.EncodeToString(subject[:]) || s.Submitter != hex.EncodeToString(o.SubmitterPrincipal[:]) ||
			!validInstallDigest(s.Authority) || !validInstallDigest(s.Revocation) {
			return ErrDenied
		}
		exact, err := originalIDEJSON(e)
		if err != nil || string(exact) != raw[i] {
			return ErrDenied
		}
		items[i] = deskItem{purpose, s.Authority, s.Policy, s.Decision, s.Revocation, s.Submitter, e.Certificate, raw[i], s.Issued, s.Expires, s, keys[i]}
	}
	return d.accept(ctx, &held, hex.EncodeToString(o.OperationID[:]), items[:])
}

const deskAccess = `SELECT current_setting('transaction_read_only')='on',
 has_table_privilege('ynx_review.decision','INSERT') AND has_table_privilege('ynx_review.received','INSERT'),
 EXISTS(SELECT FROM pg_catalog.pg_class t WHERE t.relnamespace='ynx_review'::regnamespace AND t.relkind IN ('r','p')
 AND (has_table_privilege(t.oid,'UPDATE,DELETE,TRUNCATE,TRIGGER') OR has_any_column_privilege(t.oid,'UPDATE')
 OR (($3 OR t.relname NOT IN ('decision','received')) AND has_any_column_privilege(t.oid,'INSERT'))))
 FROM pg_catalog.pg_roles WHERE rolname=session_user AND current_user=session_user AND current_user::text=$1
 AND current_database()=$2 AND NOT (rolsuper OR rolcreaterole OR rolbypassrls)
 AND NOT has_schema_privilege('ynx_review','CREATE') AND NOT pg_is_in_recovery()`

func (d *reviewDesk) accept(ctx context.Context, held *heldDecisions, slot string, items []deskItem) (err error) {
	if ctx == nil || ctx.Err() != nil || d == nil || d.pool == nil || !text(d.database) || !text(d.login) || !validInstallDigest(slot) || held == nil || len(items) != len(held.files) {
		return ErrDenied
	}
	if _, ok := ctx.Deadline(); !ok {
		return ErrDenied
	}
	tx, e := d.pool.BeginTx(ctx, &sql.TxOptions{ReadOnly: d.observeOnly, Isolation: sql.LevelReadCommitted})
	if e != nil {
		return ErrUnknown
	}
	defer func() {
		if e := tx.Rollback(); e != nil && !errors.Is(e, sql.ErrTxDone) {
			err = errors.Join(ErrUnknown, err)
		}
	}()
	var ro, write, extra bool
	if tx.QueryRowContext(ctx, deskAccess, d.login, d.database, d.observeOnly).Scan(&ro, &write, &extra) != nil || ro != d.observeOnly || write == ro || extra {
		return ErrDenied
	}
	var chain []byte
	now := time.Now().UnixMilli()
	deadline := int64(1<<63 - 1)
	for _, v := range items {
		if v.authority == v.submitter || !validInstallDigest(v.choice.pin) || v.issued <= 0 || v.issued > now || v.expires <= now {
			return ErrDenied
		}
		for _, field := range []string{v.policy, v.authority, v.decision, v.revocation, v.submitter} {
			if !text(field) {
				return ErrDenied
			}
		}
		var locked, held bool
		// Separate statements ensure a fresh snapshot after winning both fences.
		if tx.QueryRowContext(ctx, `SELECT pg_try_advisory_xact_lock_shared(1431193651,hashtext(jsonb_build_array($1::text,$2::text)::text)),
   pg_try_advisory_xact_lock_shared(1431193652,hashtext($3::text))`, v.authority, v.policy, v.revocation).Scan(&locked, &held) != nil || !locked || !held {
			return ErrUnknown
		}
		c := firstCurrent{authority: v.authority, policy: v.policy}
		e = tx.QueryRowContext(ctx, `SELECT chain_id,pk_a,pk_b,active_from,current_height,valid_until_ms FROM ynx_review.authority a
    WHERE authority_ref=$1 AND policy_revision=$2 AND purpose=$3
    AND NOT EXISTS(SELECT FROM ynx_review.withdrawn_authority WHERE authority_ref=$1 AND policy_revision=$2)
    AND NOT EXISTS(SELECT FROM ynx_review.withdrawn_decision WHERE revocation_ref=$4)`, v.authority, v.policy, v.purpose, v.revocation).Scan(&c.chain, &c.a, &c.b, &c.from, &c.height, &c.until)
		if e != nil {
			return ErrUnknown
		}
		if c.until <= now || c.commitment(v.purpose) != v.choice.pin || c.height < v.choice.floor ||
			chain != nil && !bytes.Equal(chain, c.chain) || !c.verify(v.purpose, v.certificate, v.statement) {
			return ErrDenied
		}
		chain = c.chain
		deadline = min(deadline, v.expires, c.until)
	}
	if held.current(ctx) != nil {
		return ErrUnknown
	}
	for _, v := range items {
		digest := hash([]byte(v.raw))
		if !d.observeOnly {
			if _, e = tx.ExecContext(ctx, `INSERT INTO ynx_review.decision(decision_sha256,authority_ref,policy_revision,decision_ref,revocation_ref,submitter,valid_until_ms)
    VALUES($1,$2,$3,$4,$5,$6,$7)`, digest, v.authority, v.policy, v.decision, v.revocation, v.submitter, v.expires); e != nil {
				return ErrUnknown
			}
			if _, e = tx.ExecContext(ctx, `INSERT INTO ynx_review.received(operation_sha256,purpose,decision_sha256) VALUES($1,$2,$3)`, slot, v.purpose, digest); e != nil {
				return ErrUnknown
			}
		}
		var ok bool
		if tx.QueryRowContext(ctx, `SELECT approved AND NOT revoked FROM ynx_review.received JOIN ynx_review.first_publisher_current USING(decision_sha256,purpose)
    WHERE operation_sha256=$1 AND purpose=$2 AND decision_sha256=$3 AND authority_ref=$4 AND policy_revision=$5
    AND decision_ref=$6 AND revocation_ref=$7 AND submitter=$8`, slot, v.purpose, digest, v.authority, v.policy, v.decision, v.revocation, v.submitter).Scan(&ok) != nil || !ok {
			return ErrUnknown
		}
	}
	if held.current(ctx) != nil {
		return ErrUnknown
	}
	if t := time.Now().UnixMilli(); t < now || t >= deadline || ctx.Err() != nil {
		return ErrUnknown
	}
	if tx.Commit() != nil {
		return ErrUnknown
	}
	if held.current(ctx) != nil {
		return ErrUnknown
	}
	if t := time.Now().UnixMilli(); t < now || t >= deadline || ctx.Err() != nil {
		return ErrUnknown
	}
	return nil
}

func (h *heldDecisions) acquire(ctx context.Context, d *reviewDesk, pins ...OriginalVerifierFile) error {
	if d == nil || !d.used.CompareAndSwap(false, true) {
		return ErrUnknown
	}
	return h.openSelected(ctx, pins...)
}
