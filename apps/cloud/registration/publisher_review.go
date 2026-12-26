//go:build ide_ledger_custodian && ide_publisher_review

// Private overlay for the R3 custodian only. Never link into cloudd.
package developerauthority

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"strconv"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch"
)

const firstPurpose = "ide-publisher-first-registration/v1"

type firstStatement struct {
	Purpose    string          `json:"purpose"`
	Authority  string          `json:"authority"`
	Decision   string          `json:"decision"`
	Revocation string          `json:"revocation"`
	Policy     string          `json:"policy"`
	Source     string          `json:"source"`
	Instance   string          `json:"instance"`
	Operation  string          `json:"operation"`
	Database   string          `json:"database"`
	Role       string          `json:"role"`
	Ref        DeploymentV2Ref `json:"ref"`
	Epoch      string          `json:"epoch"`
	Current    string          `json:"current"`
	Original   string          `json:"originalSHA256"`
	Submitter  string          `json:"submitter"`
	Issued     int64           `json:"issuedAtMs"`
	Expires    int64           `json:"expiresAtMs"`
}

type firstEnvelope struct {
	Statement   firstStatement `json:"statement"`
	Certificate string         `json:"certificate"`
}

// Private state retained by the trusted custodian. Authority and ledger are
// independently pinned pools, with no caller-selected DSNs or trust material.
type firstOwner struct {
	publisherOriginal string
	// Independent release commitment, never derived from the submitted envelope.
	authorityPin                                string
	minimumHeight                               uint64
	ledger, review                              *sql.DB
	database, role, reviewDB, reader, submitter string
	recovery                                    bool
}

func (c firstCurrent) anchor() string {
	raw, err := ynxbatch.EncodeFields([]byte(firstPurpose), []byte(c.authority), []byte(c.policy), c.chain, c.a, c.b, []byte(strconv.FormatUint(c.from, 10)))
	if err != nil {
		return ""
	}
	return hash(raw)
}

var _ publisherDecisionOwner = (*firstOwner)(nil)

// Assess access under the actual login. The pinned pool must use identical
// sessions and reserve a second connection for R3's rechecks inside a tx.
const ledgerAccess = `SELECT current_database(),current_user::text,
 current_setting('transaction_read_only')='on',
 has_table_privilege('public.auth_ide_deployment_v2_registered_currents','SELECT')
 AND has_table_privilege('public.auth_ide_publisher_attempts','SELECT'),
 has_table_privilege('public.auth_ide_deployment_v2_registered_currents','INSERT'),
 has_table_privilege('public.auth_ide_publisher_attempts','INSERT'),
 has_column_privilege('public.auth_ide_publisher_attempts','phase','UPDATE'),
 has_any_column_privilege('public.auth_ide_deployment_v2_registered_currents','UPDATE')
 OR has_table_privilege('public.auth_ide_deployment_v2_registered_currents','DELETE,TRUNCATE,TRIGGER')
 OR has_table_privilege('public.auth_ide_publisher_attempts','DELETE,TRUNCATE,TRIGGER')
 OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid='public.auth_ide_publisher_attempts'::regclass
 AND attnum>0 AND NOT attisdropped AND attname<>'phase' AND has_column_privilege(attrelid,attnum,'UPDATE'))
 OR EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=session_user AND (rolsuper OR rolcreaterole OR rolbypassrls)),
 has_any_column_privilege('public.auth_ide_deployment_v2_registered_currents','INSERT')
 OR has_any_column_privilege('public.auth_ide_publisher_attempts','INSERT')
 WHERE current_user=session_user`

func (o *firstOwner) checkAccess(ctx context.Context, db *sql.DB, recovery bool) error {
	if o == nil || ctx == nil || ctx.Err() != nil || db == nil || db != o.ledger || db == o.review || o.review == nil || recovery != o.recovery ||
		!text(o.database) || !text(o.role) || !text(o.reviewDB) || !text(o.reader) || !text(o.submitter) || o.role == o.reader || o.database == o.reviewDB {
		return ErrDenied
	}
	var name, user string
	var ro, read, ins, res, commit, excess, anyInsert bool
	if err := db.QueryRowContext(ctx, ledgerAccess).Scan(&name, &user, &ro, &read, &ins, &res, &commit, &excess, &anyInsert); err != nil {
		return ErrUnknown
	}
	if name != o.database || user != o.role || ro != recovery || !read || excess ||
		(recovery && (anyInsert || commit || ins || res)) || (!recovery && !(ins && res && commit)) {
		return ErrDenied
	}
	return ctx.Err()
}

// The independent authority owns this view. Only the digest of the exact
// decision crosses the lookup boundary. No expected facts or public keys
// from the applicant are supplied to the authority.
const currentReview = `SELECT authority_ref,decision_ref,revocation_ref,policy_revision,
 chain_id,pk_a,pk_b,active_from,current_height,submitter,valid_until_ms
 FROM ynx_review.first_publisher_current
 WHERE decision_sha256=$1 AND current_database()=$2 AND current_user::text=$3
 AND current_user=session_user AND current_setting('transaction_read_only')='on'
 AND NOT pg_is_in_recovery()
 AND NOT has_table_privilege('ynx_review.first_publisher_current','INSERT,UPDATE,DELETE,TRUNCATE')
 AND NOT has_any_column_privilege('ynx_review.first_publisher_current','INSERT,UPDATE')
 AND NOT has_schema_privilege('ynx_review','CREATE')
 AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class t WHERE t.relnamespace='ynx_review'::regnamespace
 AND t.relkind IN ('r','p') AND (has_table_privilege(t.oid,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
 OR has_any_column_privilege(t.oid,'INSERT,UPDATE')))
 AND purpose='ide-publisher-first-registration/v1' AND revoked IS FALSE AND approved IS TRUE
 LIMIT 2`

type firstCurrent struct {
	authority, decision, revocation, policy string
	chain, a, b                             []byte
	from, height                            uint64
	submitter                               string
	until                                   int64
}

type firstLeaseKey struct{}
type firstLease struct {
	owner                                 *firstOwner
	tx                                    *sql.Tx
	digest, authority, policy, revocation string
}

// Enter the review transaction before R3 can reserve anything. Keep the
// shared transaction locks through R3's COMMIT and final current check.
// A fresh READ COMMITTED snapshot after acquisition closes the lookup gap.
func installReviewed(ctx context.Context, h *publisherCustody) (result error) {
	if h == nil || h.recoveryOnly || ctx == nil || ctx.Err() != nil || !approvalHex.MatchString(h.decisionPin.SHA256) {
		return ErrDenied
	}
	owner, ok := h.owner.(*firstOwner)
	if !ok || owner == nil || owner.recovery {
		return ErrDenied
	}
	if _, bounded := ctx.Deadline(); !bounded {
		return ErrDenied
	}
	if err := owner.checkAccess(ctx, h.db, false); err != nil {
		return err
	}
	// Cancellation still stops the ledger operation. Keep the release
	// transaction alive until the synchronous ledger call has returned.
	conn, err := owner.review.Conn(ctx)
	if err != nil {
		return ErrUnknown
	}
	defer func() {
		if e := conn.Close(); e != nil {
			result = errors.Join(result, ErrUnknown, e)
		}
	}()
	tx, err := conn.BeginTx(context.WithoutCancel(ctx), &sql.TxOptions{Isolation: sql.LevelReadCommitted, ReadOnly: true})
	if err != nil {
		return ErrUnknown
	}
	defer func() {
		if e := tx.Rollback(); e != nil {
			result = errors.Join(result, ErrUnknown, e)
		}
	}()
	lease := &firstLease{owner: owner, tx: tx, digest: h.decisionPin.SHA256}
	var authority, decision bool
	err = tx.QueryRowContext(ctx, `SELECT authority_ref,policy_revision,revocation_ref,holds_authority,holds_decision
        FROM ynx_review.first_publisher_lease WHERE decision_sha256=$1
        AND current_database()=$2 AND current_user::text=$3 AND current_user=session_user
        AND current_setting('transaction_read_only')='on' AND NOT pg_is_in_recovery()`,
		lease.digest, owner.reviewDB, owner.reader).Scan(&lease.authority, &lease.policy, &lease.revocation, &authority, &decision)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrDenied
	}
	if err != nil || !authority || !decision {
		return ErrUnknown
	}
	return h.installOnce(context.WithValue(ctx, firstLeaseKey{}, lease))
}

func (o *firstOwner) current(ctx context.Context, pin string) (firstCurrent, error) {
	var c firstCurrent
	var rows *sql.Rows
	var err error
	lease, _ := ctx.Value(firstLeaseKey{}).(*firstLease)
	if !o.recovery {
		if lease == nil || lease.owner != o || lease.tx == nil || lease.digest != pin {
			return c, ErrDenied
		}
		rows, err = lease.tx.QueryContext(ctx, currentReview, pin, o.reviewDB, o.reader)
	} else {
		rows, err = o.review.QueryContext(ctx, currentReview, pin, o.reviewDB, o.reader)
	}
	if err != nil {
		return c, ErrUnknown
	}
	defer rows.Close()
	if !rows.Next() {
		if rows.Err() != nil {
			return c, ErrUnknown
		}
		return c, ErrDenied
	}
	if rows.Scan(&c.authority, &c.decision, &c.revocation, &c.policy, &c.chain, &c.a, &c.b, &c.from, &c.height, &c.submitter, &c.until) != nil {
		return c, ErrUnknown
	}
	if !o.recovery && (lease.authority != c.authority || lease.revocation != c.revocation || lease.policy != c.policy) {
		return c, ErrDenied
	}
	if rows.Next() {
		return c, ErrDenied
	}
	if rows.Err() != nil || rows.Close() != nil {
		return c, ErrUnknown
	}
	return c, nil
}

func (o *firstOwner) verifyFirstRegistration(ctx context.Context, db *sql.DB, raw string) (publisherDecisionFacts, error) {
	var zero publisherDecisionFacts
	if o == nil || len(raw) == 0 || len(raw) > 393216 {
		return zero, ErrDenied
	}
	if err := o.checkAccess(ctx, db, o.recovery); err != nil {
		return zero, err
	}
	pin := hash([]byte(raw))
	live, err := o.current(ctx, pin)
	if err != nil {
		return zero, err
	}
	facts, err := o.authenticate(raw, live)
	if err != nil {
		return zero, err
	}
	// Do not let a revoked or superseded observation survive signature verification.
	last, err := o.current(ctx, pin)
	if err != nil {
		return zero, err
	}
	if ctx.Err() != nil || last.height < live.height || last.from != live.from || last.height < last.from ||
		!bytes.Equal(last.chain, live.chain) || !bytes.Equal(last.a, live.a) || !bytes.Equal(last.b, live.b) ||
		last.authority != live.authority || last.decision != live.decision || last.policy != live.policy ||
		last.revocation != live.revocation || last.submitter != live.submitter || last.until != live.until ||
		time.Now().UnixMilli() >= last.until || time.Now().UnixMilli() >= facts.expires {
		return zero, ErrDenied
	}
	return facts, nil
}

// bindFirstOwner is only for a separately admitted custodian with retained
// pools, peer identity and release pins. The selected role must also match
// the exact physical file held again by R3. No command-line factory.
func bindFirstOwner(ctx context.Context, selected firstOwner, h *publisherCustody) error {
	if h == nil || h.owner != nil || h.db != selected.ledger || h.databaseTarget != selected.database ||
		h.role != selected.role || h.recoveryOnly != selected.recovery ||
		!approvalHex.MatchString(selected.authorityPin) || len(selected.publisherOriginal) == 0 ||
		len(selected.publisherOriginal) > 32768 || hash([]byte(selected.publisherOriginal)) != h.originalPin.SHA256 ||
		int64(len(selected.publisherOriginal)) != h.originalPin.Bytes {
		return ErrDenied
	}
	if err := selected.checkAccess(ctx, h.db, h.recoveryOnly); err != nil {
		return err
	}
	h.owner = &selected
	return nil
}

func (o *firstOwner) distinctPublisher(s firstStatement, c firstCurrent) bool {
	raw := []byte(o.publisherOriginal)
	var r originalDeploymentV2Role
	if len(raw) > 32768 || hash(raw) != s.Original || !deploymentV2Canonical(raw, &r) ||
		r.NetworkID != hex.EncodeToString(c.chain) || r.KeyRole != "deployment-release-v2" ||
		r.Ref != s.Ref || r.Epoch != s.Epoch || r.LedgerCurrentRef != s.Current ||
		r.SubjectOwner == c.authority {
		return false
	}
	a, errA := base64.RawURLEncoding.Strict().DecodeString(r.PKA)
	b, errB := base64.RawURLEncoding.Strict().DecodeString(r.PKB)
	return errA == nil && errB == nil && len(a) == 2592 && len(b) == 64 &&
		!bytes.Equal(a, c.a) && !bytes.Equal(b, c.b)
}

func (o *firstOwner) authenticate(raw string, c firstCurrent) (publisherDecisionFacts, error) {
	var zero publisherDecisionFacts
	if !approvalHex.MatchString(o.authorityPin) || c.height < o.minimumHeight || o.authorityPin != c.anchor() {
		return zero, ErrDenied
	}
	var e firstEnvelope
	if !deploymentV2Canonical([]byte(raw), &e) {
		return zero, ErrDenied
	}
	exact, err := originalIDEJSON(e)
	if err != nil || string(exact) != raw {
		return zero, ErrDenied
	}
	s := e.Statement
	for _, v := range []string{s.Source, s.Instance, s.Role, s.Database, s.Operation, s.Current, s.Authority, s.Decision, s.Revocation, s.Policy, s.Submitter, s.Ref.Realm, s.Ref.Tenant, s.Ref.ID} {
		if !text(v) {
			return zero, ErrDenied
		}
	}
	now := time.Now().UnixMilli()
	if !o.distinctPublisher(s, c) || s.Purpose != firstPurpose || s.Ref.Kind != "publisher" || !deploymentV2U64(s.Ref.Rev) || !deploymentV2U64(s.Epoch) || !approvalHex.MatchString(s.Original) ||
		s.Authority != c.authority || s.Decision != c.decision || s.Revocation != c.revocation || s.Policy != c.policy ||
		s.Submitter != c.submitter || s.Submitter != o.submitter || s.Submitter == s.Authority ||
		s.Database != o.database || s.Role != o.role || s.Issued <= 0 || s.Issued > now || now >= s.Expires || now >= c.until {
		return zero, ErrDenied
	}
	proof, err := base64.RawURLEncoding.Strict().DecodeString(e.Certificate)
	if err != nil || base64.RawURLEncoding.EncodeToString(proof) != e.Certificate {
		return zero, ErrDenied
	}
	msg, err := originalIDEJSON(s)
	if err != nil {
		return zero, ErrDenied
	}
	reg := ynxbatch.Registration{AlgorithmVersion: ynxbatch.Version, Owner: c.authority, Purpose: firstPurpose, PolicyRevision: c.policy, ChainID: c.chain, PKA: c.a, PKB: c.b, Enabled: true, ActiveFrom: c.from}
	verifier, err := ynxbatch.NewVerifier(ynxbatch.VerifierOptions{ChainID: c.chain, Purpose: firstPurpose, ResolveTrustedOwner: func(ynxbatch.TrustRequest) (ynxbatch.Registration, error) { return reg, nil }})
	if err != nil || verifier.VerifyWholeBatch(proof, [][]byte{msg}, c.height) != nil {
		return zero, ErrDenied
	}
	return publisherDecisionFacts{binding: publisherDecisionBinding{source: s.Source, instance: s.Instance, role: s.Role, operation: s.Operation, epoch: s.Epoch, current: s.Current, originalDigest: s.Original, databaseTarget: s.Database, ref: s.Ref}, authorityRef: s.Authority, decisionRef: s.Decision, issued: s.Issued, expires: s.Expires}, nil
}
