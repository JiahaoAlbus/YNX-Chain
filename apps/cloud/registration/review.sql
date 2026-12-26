-- Independent reviewer database only. Install once under its own custodian.
-- No trust rows, role creation, automatic grants or ledger mutations.
BEGIN;
CREATE SCHEMA ynx_review;
REVOKE ALL ON SCHEMA ynx_review FROM PUBLIC;
CREATE TABLE ynx_review.authority (
    authority_ref text NOT NULL,
    policy_revision text NOT NULL,
    purpose text NOT NULL CHECK(purpose='ide-publisher-first-registration/v1'),
    chain_id bytea NOT NULL CHECK(octet_length(chain_id)=32),
    pk_a bytea NOT NULL CHECK(octet_length(pk_a)=2592),
    pk_b bytea NOT NULL CHECK(octet_length(pk_b)=64),
    active_from bigint NOT NULL CHECK(active_from>=0),
    current_height bigint NOT NULL CHECK(current_height>=active_from),
    valid_until_ms bigint NOT NULL CHECK(valid_until_ms>0),
    PRIMARY KEY(authority_ref,policy_revision)
);
CREATE TABLE ynx_review.decision (
    decision_sha256 text PRIMARY KEY CHECK(decision_sha256 ~ '^[a-f0-9]{64}$'),
    authority_ref text NOT NULL,
    policy_revision text NOT NULL,
    decision_ref text UNIQUE NOT NULL,
    revocation_ref text UNIQUE NOT NULL,
    submitter text NOT NULL CHECK(submitter<>authority_ref),
    valid_until_ms bigint NOT NULL CHECK(valid_until_ms>0),
    FOREIGN KEY(authority_ref,policy_revision) REFERENCES ynx_review.authority
);
-- Withdrawal is permanent for the original decision or key revision.
CREATE TABLE ynx_review.withdrawn_decision (
    revocation_ref text PRIMARY KEY REFERENCES ynx_review.decision(revocation_ref)
);
CREATE TABLE ynx_review.withdrawn_authority (
    authority_ref text NOT NULL,
    policy_revision text NOT NULL,
    PRIMARY KEY(authority_ref,policy_revision),
    FOREIGN KEY(authority_ref,policy_revision) REFERENCES ynx_review.authority
);
CREATE VIEW ynx_review.first_publisher_current WITH (security_barrier=true) AS
 SELECT a.authority_ref, d.decision_ref, d.revocation_ref, a.policy_revision,
        a.chain_id,a.pk_a,a.pk_b,a.active_from,a.current_height,d.submitter,
        least(a.valid_until_ms,d.valid_until_ms) AS valid_until_ms,
        d.decision_sha256,a.purpose,
        (wd.revocation_ref IS NOT NULL OR wa.authority_ref IS NOT NULL) AS revoked,
        least(a.valid_until_ms,d.valid_until_ms)>extract(epoch FROM clock_timestamp())*1000 AS approved
 FROM ynx_review.authority a JOIN ynx_review.decision d USING(authority_ref,policy_revision)
 LEFT JOIN ynx_review.withdrawn_decision wd ON wd.revocation_ref=d.revocation_ref
 LEFT JOIN ynx_review.withdrawn_authority wa ON wa.authority_ref=a.authority_ref AND wa.policy_revision=a.policy_revision;
REVOKE ALL ON ALL TABLES IN SCHEMA ynx_review FROM PUBLIC;
COMMIT;
