-- Apply only to the independently operated review database after review.sql.
-- No keys, roles, grants or decisions are installed here.
BEGIN;
CREATE TABLE ynx_review.received (
  operation_sha256 text NOT NULL CHECK(operation_sha256 ~ '^[a-f0-9]{64}$'),
  purpose text NOT NULL CHECK(purpose IN ('ide-publisher-first-registration/v1',
    'ide-e11-signer-installation/v1','ide-e11-native-release/v1')),
  decision_sha256 text NOT NULL UNIQUE REFERENCES ynx_review.decision(decision_sha256),
  PRIMARY KEY(operation_sha256,purpose)
);
REVOKE ALL ON ynx_review.received FROM PUBLIC;
CREATE FUNCTION ynx_review.keep_receipt() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog AS $$
BEGIN
 RAISE EXCEPTION 'original decision receipt is immutable';
END $$;
REVOKE ALL ON FUNCTION ynx_review.keep_receipt() FROM PUBLIC;
CREATE TRIGGER keep_receipt BEFORE UPDATE OR DELETE OR TRUNCATE ON ynx_review.received
FOR EACH STATEMENT EXECUTE FUNCTION ynx_review.keep_receipt();
COMMIT;
