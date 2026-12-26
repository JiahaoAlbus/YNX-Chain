-- Independent reviewer database only. Install once under its own custodian.
-- No trust rows, role creation, automatic grants or ledger mutations.
BEGIN;
CREATE SCHEMA ynx_review;
REVOKE ALL ON SCHEMA ynx_review FROM PUBLIC;
CREATE TABLE ynx_review.authority (
    authority_ref text NOT NULL,
    policy_revision text NOT NULL,
    purpose text NOT NULL CHECK(purpose IN ('ide-publisher-first-registration/v1',
        'ide-e11-signer-installation/v1','ide-e11-native-release/v1')),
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
-- Scope the read lease to the selected authority revision and decision.
-- Only actual mutations to one of these two identities must serialize.
CREATE FUNCTION ynx_review.serialize_change() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='TRUNCATE' THEN
    RAISE EXCEPTION 'review history must be retained';
 END IF;
 IF TG_TABLE_NAME IN ('withdrawn_decision','withdrawn_authority') AND TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'withdrawal is permanent';
 END IF;
 IF TG_TABLE_NAME IN ('authority','withdrawn_authority') THEN
    IF TG_OP<>'INSERT' THEN
       PERFORM pg_advisory_xact_lock(1431193651,hashtext(jsonb_build_array(OLD.authority_ref,OLD.policy_revision)::text));
    END IF;
    IF TG_OP<>'DELETE' THEN
       PERFORM pg_advisory_xact_lock(1431193651,hashtext(jsonb_build_array(NEW.authority_ref,NEW.policy_revision)::text));
    END IF;
 ELSE
    IF TG_OP<>'INSERT' THEN
       PERFORM pg_advisory_xact_lock(1431193652,hashtext(OLD.revocation_ref));
    END IF;
    IF TG_OP<>'DELETE' THEN
       PERFORM pg_advisory_xact_lock(1431193652,hashtext(NEW.revocation_ref));
    END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION ynx_review.serialize_change() FROM PUBLIC;
DO $$
DECLARE rel text;
BEGIN
 FOREACH rel IN ARRAY ARRAY['authority','decision','withdrawn_decision','withdrawn_authority'] LOOP
   EXECUTE format('CREATE TRIGGER serialize_change BEFORE INSERT OR UPDATE OR DELETE ON ynx_review.%I FOR EACH ROW EXECUTE FUNCTION ynx_review.serialize_change()',rel);
   EXECUTE format('CREATE TRIGGER retain_history BEFORE TRUNCATE ON ynx_review.%I FOR EACH STATEMENT EXECUTE FUNCTION ynx_review.serialize_change()',rel);
 END LOOP;
END $$;

CREATE VIEW ynx_review.first_publisher_lease WITH (security_barrier=true) AS
 SELECT decision_sha256,authority_ref,policy_revision,revocation_ref,purpose,
   pg_catalog.pg_try_advisory_xact_lock_shared(1431193651,pg_catalog.hashtext(pg_catalog.jsonb_build_array(authority_ref,policy_revision)::text)) AS holds_authority,
   pg_catalog.pg_try_advisory_xact_lock_shared(1431193652,pg_catalog.hashtext(revocation_ref)) AS holds_decision
 FROM ynx_review.first_publisher_current WHERE approved AND NOT revoked;
REVOKE ALL ON ALL TABLES IN SCHEMA ynx_review FROM PUBLIC;
COMMIT;
