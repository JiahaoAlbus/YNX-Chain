//go:build (ide_ledger_custodian && ide_publisher_review) || ide_installer_review

package developerauthority

import (
	"context"
	"database/sql"
	"encoding/base64"
	"errors"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch"
	"strconv"
)

// Only the independently selected operation and decision digests cross
// the lookup boundary. A current decision alone cannot establish intake.
// Check the immutable receipt both at lease acquisition and on every read.
const receiptMatch = " JOIN ynx_review.received USING(decision_sha256,purpose) WHERE operation_sha256=$5 AND "

func (s firstStatement) receiptSlot() (string, error) {
	raw, e := originalIDEJSON([3]string{s.Source, s.Instance, s.Operation})
	if e != nil {
		return "", ErrDenied
	}
	return hash(raw), nil
}

const currentReview = `SELECT authority_ref,decision_ref,revocation_ref,policy_revision,
 chain_id,pk_a,pk_b,active_from,current_height,submitter,valid_until_ms
 FROM ynx_review.first_publisher_current` + receiptMatch + `decision_sha256=$1 AND current_database()=$2 AND current_user::text=$3
 AND current_user=session_user AND current_setting('transaction_read_only')='on'
 AND NOT pg_is_in_recovery()
 AND NOT has_table_privilege('ynx_review.first_publisher_current','INSERT,UPDATE,DELETE,TRUNCATE')
 AND NOT has_any_column_privilege('ynx_review.first_publisher_current','INSERT,UPDATE')
 AND NOT has_schema_privilege('ynx_review','CREATE')
 AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class t WHERE t.relnamespace='ynx_review'::regnamespace
 AND t.relkind IN ('r','p') AND (has_table_privilege(t.oid,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
 OR has_any_column_privilege(t.oid,'INSERT,UPDATE')))
 AND purpose=$4 AND revoked IS FALSE AND approved IS TRUE
 LIMIT 2`

type firstCurrent struct {
	authority, decision, revocation, policy string
	chain, a, b                             []byte
	from, height                            uint64
	submitter                               string
	until                                   int64
}

func (c firstCurrent) commitment(purpose string) string {
	raw, err := ynxbatch.EncodeFields([]byte(purpose), []byte(c.authority), []byte(c.policy), c.chain, c.a, c.b, []byte(strconv.FormatUint(c.from, 10)))
	if err != nil {
		return ""
	}
	return hash(raw)
}

type reviewSelection struct{ digest, authority, policy, revocation string }

func (lease *reviewSelection) lock(ctx context.Context, tx *sql.Tx, db, reader, purpose, slot string) error {
	var authority, decision bool
	err := tx.QueryRowContext(ctx, `SELECT authority_ref,policy_revision,revocation_ref,holds_authority,holds_decision
        FROM ynx_review.first_publisher_lease`+receiptMatch+`decision_sha256=$1
        AND purpose=$4 AND current_database()=$2 AND current_user::text=$3 AND current_user=session_user
        AND current_setting('transaction_read_only')='on' AND NOT pg_is_in_recovery()`,
		lease.digest, db, reader, purpose, slot).Scan(&lease.authority, &lease.policy, &lease.revocation, &authority, &decision)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrDenied
	}
	if err != nil || !authority || !decision {
		return ErrUnknown
	}
	return nil
}
func (lease reviewSelection) matches(c firstCurrent) bool {
	return lease.authority == c.authority && lease.policy == c.policy && lease.revocation == c.revocation
}
func scanReview(rows *sql.Rows, err error) (firstCurrent, error) {
	var c firstCurrent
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
	if rows.Next() {
		return c, ErrDenied
	}
	if rows.Err() != nil || rows.Close() != nil {
		return c, ErrUnknown
	}
	return c, nil
}

func (c firstCurrent) verify(purpose, certificate string, statement any) bool {
	proof, err := base64.RawURLEncoding.Strict().DecodeString(certificate)
	if err != nil || base64.RawURLEncoding.EncodeToString(proof) != certificate {
		return false
	}
	msg, err := originalIDEJSON(statement)
	if err != nil {
		return false
	}
	reg := ynxbatch.Registration{AlgorithmVersion: ynxbatch.Version, Owner: c.authority, Purpose: purpose, PolicyRevision: c.policy, ChainID: c.chain, PKA: c.a, PKB: c.b, Enabled: true, ActiveFrom: c.from}
	verifier, err := ynxbatch.NewVerifier(ynxbatch.VerifierOptions{ChainID: c.chain, Purpose: purpose, ResolveTrustedOwner: func(ynxbatch.TrustRequest) (ynxbatch.Registration, error) { return reg, nil }})
	if err != nil || verifier.VerifyWholeBatch(proof, [][]byte{msg}, c.height) != nil {
		return false
	}
	return true
}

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
