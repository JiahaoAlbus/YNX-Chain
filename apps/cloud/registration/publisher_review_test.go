//go:build ide_ledger_custodian && ide_publisher_review

package developerauthority

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch"
	"github.com/lib/pq"
)

func publicDecision(t *testing.T) ([]byte, []byte, firstCurrent) {
	t.Helper()
	k, p, err := ynxbatch.KeyGen()
	if err != nil {
		t.Fatal(err)
	}
	defer k.Destroy()
	now := time.Now().UnixMilli()
	c := firstCurrent{authority: "PUBLIC-reviewer", decision: "PUBLIC-decision", revocation: "PUBLIC-revoke", policy: "public-v1", chain: bytes.Repeat([]byte{17}, 32), a: p.PKA, b: p.PKB, from: 7, height: 10, submitter: "PUBLIC-submitter", until: now + 3600000}
	role := originalDeploymentV2Role{Schema: "ynx-registered-deployment-role-original/v2", Ref: DeploymentV2Ref{Realm: "public", Tenant: "test", Kind: "publisher", ID: "PUBLIC-only", Rev: "1"}, Epoch: "1", KeyRole: "deployment-release-v2", SubjectOwner: c.submitter, NetworkID: strings.Repeat("11", 32), PKA: base64.RawURLEncoding.EncodeToString(make([]byte, 2592)), PKB: base64.RawURLEncoding.EncodeToString(make([]byte, 64)), LedgerCurrentRef: "PUBLIC-current", Status: "active", IssuedAtMS: now - 1000, ExpiresAtMS: c.until}
	original := mustIDEJSON(t, role)
	st := firstStatement{Purpose: firstPurpose, Authority: c.authority, Decision: c.decision, Policy: c.policy, Revocation: c.revocation, Source: "PUBLIC-source", Instance: "PUBLIC-instance", Operation: "PUBLIC-op", Database: "public_ledger", Role: "public_writer", Ref: role.Ref, Epoch: role.Epoch, Current: role.LedgerCurrentRef, Original: hash(original), Submitter: c.submitter, Issued: now, Expires: c.until}
	batch, err := ynxbatch.BatchSign(k, ynxbatch.Metadata{ChainID: c.chain, Owner: c.authority, Purpose: firstPurpose}, [][]byte{mustIDEJSON(t, st)}, ynxbatch.SignOptions{})
	if err != nil {
		t.Fatal(err)
	}
	defer batch.Discard()
	proof, err := batch.CertificateWire()
	if err != nil {
		t.Fatal(err)
	}
	return original, mustIDEJSON(t, firstEnvelope{st, base64.RawURLEncoding.EncodeToString(proof)}), c
}

func TestFirstDecisionSignatures(t *testing.T) {
	role, raw, c := publicDecision(t)
	owner := firstOwner{publisherOriginal: string(role), authorityPin: c.anchor(), minimumHeight: 7, database: "public_ledger", role: "public_writer", submitter: "PUBLIC-submitter"}
	facts, err := owner.authenticate(string(raw), c)
	if err != nil || facts.binding.operation != "PUBLIC-op" {
		t.Fatal("valid", err)
	}
	reject := func(data []byte, cur firstCurrent) {
		t.Helper()
		if _, err := owner.authenticate(string(data), cur); !errors.Is(err, ErrDenied) {
			t.Fatal("unexpected acceptance", err)
		}
	}
	for _, x := range []string{"PUBLIC-op", "PUBLIC-source", "PUBLIC-current", "PUBLIC-instance", "PUBLIC-only", firstPurpose} {
		reject(bytes.Replace(raw, []byte(x), []byte("changed"), 1), c)
	}
	reject(append(raw, ' '), c)
	owner.publisherOriginal += " "
	reject(raw, c)
	owner.publisherOriginal = string(role)
	var decoded firstEnvelope
	if !deploymentV2Canonical(raw, &decoded) {
		t.Fatal("input")
	}
	for _, edit := range []func(*firstCurrent){
		func(q *firstCurrent) { q.a = make([]byte, 2592) },
		func(q *firstCurrent) { q.b = make([]byte, 64) },
		func(q *firstCurrent) { q.chain = make([]byte, 32) },
	} {
		q := c
		edit(&q)
		if owner.distinctPublisher(decoded.Statement, q) {
			t.Fatal("role separation")
		}
	}
	for _, key := range [][]byte{c.a, c.b} {
		key[0] ^= 1
		reject(raw, c)
		key[0] ^= 1
	}
	for _, edit := range []func(*firstCurrent){
		func(q *firstCurrent) { q.height = 6 }, func(q *firstCurrent) { q.until = 1 }, func(q *firstCurrent) { q.revocation = "other" }, func(q *firstCurrent) { q.authority = q.submitter },
	} {
		q := c
		edit(&q)
		reject(raw, q)
	}
	var e firstEnvelope
	if !deploymentV2Canonical(raw, &e) {
		t.Fatal("fixture")
	}
	wire, _ := base64.RawURLEncoding.DecodeString(e.Certificate)
	cert, err := ynxbatch.DecodeCertificate(wire)
	if err != nil {
		t.Fatal(err)
	}
	for _, sig := range [][]byte{cert.SigmaA, cert.SigmaB} {
		sig[0] ^= 1
		bad, err := ynxbatch.EncodeCertificate(cert)
		if err != nil {
			t.Fatal(err)
		}
		e.Certificate = base64.RawURLEncoding.EncodeToString(bad)
		reject(mustIDEJSON(t, e), c)
		sig[0] ^= 1
	}
}

// Only an ephemeral PostgreSQL isolated by the accompanying runner. No TCP
// connection to the host or external database (including on partial failure).
type reviewPipe struct{ id string }

func (d reviewPipe) DialTimeout(n, a string, _ time.Duration) (net.Conn, error) { return d.Dial(n, a) }
func (d reviewPipe) Dial(_, _ string) (net.Conn, error) {
	if strings.HasPrefix(d.id, "ynx-review-") {
		// Only the private macOS runner may select this branch. Never
		// accept a DSN, absolute path or TCP address from the environment.
		const prefix = "ynx-review-"
		suffix := strings.TrimPrefix(d.id, prefix)
		if len(suffix) != 8 || strings.Trim(suffix, "abcdefghijklmnopqrstuvwxyz0123456789_") != "" {
			return nil, ErrDenied
		}
		root := filepath.Join("/private/tmp", d.id)
		dir, e := os.Lstat(root)
		if e != nil || !dir.IsDir() || dir.Mode().Perm() != 0700 {
			return nil, ErrDenied
		}
		st, ok := dir.Sys().(*syscall.Stat_t)
		if !ok || st.Uid != uint32(os.Geteuid()) || st.Uid == 0 {
			return nil, ErrDenied
		}
		pid := os.Getenv("YNX_REVIEW_QA_NATIVE_PID")
		if pid == "" || strings.Trim(pid, "0123456789") != "" {
			return nil, ErrDenied
		}
		socket := filepath.Join(root, ".s.PGSQL.5432")
		lock, e := os.ReadFile(socket + ".lock")
		if e != nil || !strings.HasPrefix(string(lock), pid+"\n"+filepath.Join(root, "data")+"\n") {
			return nil, ErrDenied
		}
		addr := &net.UnixAddr{Name: socket, Net: "unix"}
		return net.DialUnix("unix", nil, addr)
	}
	if len(d.id) != 64 || strings.Trim(d.id, "0123456789abcdef") != "" {
		return nil, ErrDenied
	}
	proof, err := exec.Command("docker", "inspect", "--format", `{{.HostConfig.NetworkMode}} {{index .Config.Labels "ynx.cloud.review"}}`, d.id).Output()
	if err != nil || strings.TrimSpace(string(proof)) != "none isolated-public-r3" {
		return nil, ErrDenied
	}
	local, remote := net.Pipe()
	cmd := exec.Command("docker", "exec", "-i", d.id, "nc", "127.0.0.1", "5432")
	in, err := cmd.StdinPipe()
	if err != nil {
		local.Close()
		remote.Close()
		return nil, err
	}
	cmd.Stdout = remote
	if err = cmd.Start(); err != nil {
		local.Close()
		remote.Close()
		in.Close()
		return nil, err
	}
	go func() { io.Copy(in, remote); in.Close() }()
	go func() { cmd.Wait(); remote.Close() }()
	return local, nil
}

// Exercise both production queries against a real isolated decision. Only
// the independently selected operation changes between the two reads.
func checkOriginalReceipt(t *testing.T, ctx context.Context, reader *sql.DB, purpose, digest, slot string) {
	t.Helper()
	tx, err := reader.BeginTx(ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelReadCommitted})
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	for _, key := range []string{slot, hash([]byte("PUBLIC-unrelated-operation"))} {
		sel := reviewSelection{digest: digest}
		e := sel.lock(ctx, tx, "public_review", "public_reader", purpose, key)
		v, readErr := scanReview(tx.QueryContext(ctx, currentReview, digest, "public_review", "public_reader", purpose, key))
		if key == slot {
			if e != nil || readErr != nil || !sel.matches(v) {
				t.Fatal("original receipt", purpose, e, readErr)
			}
		} else if !errors.Is(e, ErrDenied) || !errors.Is(readErr, ErrDenied) {
			t.Fatal("unrelated receipt", purpose, e, readErr)
		}
	}
	t.Log("exact receipt matched, unrelated operation rejected by both reads", purpose)
}

func TestFirstDecisionPG(t *testing.T) {
	id := os.Getenv("YNX_REVIEW_QA_CONTAINER")
	if id == "" {
		t.Skip("requires isolated PostgreSQL runner")
	}
	phase := os.Getenv("YNX_REVIEW_QA_PHASE")
	if phase != "insert" && phase != "observe" && phase != "revoked" && phase != "changed" {
		t.Fatal("phase")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	open := func(db, user string) *sql.DB {
		connector, err := pq.NewConnector("host=127.0.0.1 port=5432 sslmode=disable dbname=" + db + " user=" + user)
		if err != nil {
			t.Fatal(err)
		}
		connector.Dialer(reviewPipe{id})
		pool := sql.OpenDB(connector)
		t.Cleanup(func() { pool.Close() })
		return pool
	}
	o := &firstOwner{database: "public_ledger", role: "public_writer", reviewDB: "public_review", reader: "public_reader", submitter: "PUBLIC-submitter", recovery: phase != "insert"}
	o.ledger = open(o.database, o.role)
	o.review = open(o.reviewDB, o.reader)
	dir := os.Getenv("YNX_REVIEW_QA_DIR")
	if dir == "" || !filepath.IsAbs(dir) {
		t.Fatal("dir")
	}
	pin := func(name string, b []byte) OriginalVerifierFile {
		path := filepath.Join(dir, name)
		if phase == "insert" {
			f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = f.Write(b); err != nil {
				t.Fatal(err)
			}
			if err = f.Sync(); err != nil {
				t.Fatal(err)
			}
			if err = f.Close(); err != nil {
				t.Fatal(err)
			}
		} else {
			t.Fatal("only initial selection can create pins")
		}
		return OriginalVerifierFile{Path: path, Bytes: int64(len(b)), SHA256: hash(b)}
	}
	var role, raw []byte
	var decisionPin, rolePin OriginalVerifierFile
	if phase == "insert" {
		var c firstCurrent
		role, raw, c = publicDecision(t)
		o.authorityPin = c.anchor()
		pin("public-anchor", []byte(o.authorityPin))
		admin := open(o.reviewDB, "postgres")
		_, err := admin.ExecContext(ctx, `INSERT INTO ynx_review.authority VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, c.authority, c.policy, firstPurpose, c.chain, c.a, c.b, c.from, c.height, c.until)
		if err != nil {
			t.Fatal(err)
		}
		var env firstEnvelope
		if !deploymentV2Canonical(raw, &env) {
			t.Fatal("invalid test envelope")
		}
		pin("public-independent-selection", mustIDEJSON(t, env.Statement))
		decisionPin = pin("public-decision", raw)
		rolePin = pin("public-role", role)
		rawPins, e := json.Marshal([2]OriginalVerifierFile{rolePin, decisionPin})
		if e != nil {
			t.Fatal(e)
		}
		pin("public-pins", rawPins)
		desk := reviewDesk{pool: open(o.reviewDB, "public_intake"), database: o.reviewDB, login: "public_intake"}
		if err = desk.publisher(ctx, env.Statement, authorityChoice{o.authorityPin, 7}, decisionPin); err != nil {
			t.Fatal("review intake", err)
		}
	}
	if phase != "insert" {
		stored, err := os.ReadFile(filepath.Join(dir, "public-anchor"))
		if err != nil {
			t.Fatal(err)
		}
		o.authorityPin = string(stored)
	}
	o.minimumHeight = 7
	if phase != "insert" {
		var saved [2]OriginalVerifierFile
		data, e := os.ReadFile(filepath.Join(dir, "public-pins"))
		if e != nil || json.Unmarshal(data, &saved) != nil {
			t.Fatal("missing original pins")
		}
		rolePin, decisionPin = saved[0], saved[1]
		if rolePin.Path != filepath.Join(dir, "public-role") || decisionPin.Path != filepath.Join(dir, "public-decision") {
			t.Fatal("changed original path")
		}
	}
	selectedRole, err := os.ReadFile(rolePin.Path)
	if err != nil {
		t.Fatal(err)
	}
	selection, err := os.ReadFile(filepath.Join(dir, "public-independent-selection"))
	var expected firstStatement
	if err != nil || !deploymentV2Canonical(selection, &expected) {
		t.Fatal("selection", err)
	}
	retained := publisherSelection{expected: expected, rolePin: rolePin, decisionPin: decisionPin, roleBytes: string(selectedRole),
		anchor: o.authorityPin, height: o.minimumHeight, ledger: o.ledger, review: o.review, reviewDB: o.reviewDB, reader: o.reader, recovery: o.recovery}
	lease := &publicPublisherLease{value: retained}
	host := publisherHost{selected: retained, admission: lease}
	defer func() {
		if !t.Failed() && lease.released != 1 {
			t.Error("release count", lease.released)
		}
	}()
	if phase != "insert" {
		watch := reviewDesk{pool: open(o.reviewDB, "public_observer"), database: o.reviewDB, login: "public_observer", observeOnly: true}
		err = watch.publisher(ctx, expected, authorityChoice{o.authorityPin, 7}, decisionPin)
		if (phase == "observe") != (err == nil) {
			t.Fatal("review observation", phase, err)
		}
		t.Log("independent decision after restart", phase, err)
	}
	switch phase {
	case "insert":
		slot, e := expected.receiptSlot()
		if e != nil {
			t.Fatal(e)
		}
		checkOriginalReceipt(t, ctx, o.review, firstPurpose, decisionPin.SHA256, slot)
		// Delay the real COMMIT after R4's last pre-commit validation.
		ledgerAdmin := open(o.database, "postgres")
		reviewer := open(o.reviewDB, "postgres")
		_, err := ledgerAdmin.ExecContext(ctx, `
        CREATE FUNCTION public.qa_wait() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_advisory_xact_lock(9067321); RETURN NEW; END $$;
        CREATE CONSTRAINT TRIGGER qa_delay AFTER INSERT ON public.auth_ide_deployment_v2_registered_currents
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.qa_wait()`)
		if err != nil {
			t.Fatal(err)
		}
		gate, err := ledgerAdmin.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer gate.Rollback()
		if _, err = gate.ExecContext(ctx, "SELECT pg_advisory_xact_lock(9067321)"); err != nil {
			t.Fatal(err)
		}
		done := make(chan error, 1)
		go func() { done <- host.register(ctx) }()
		for {
			var waiting bool
			err = ledgerAdmin.QueryRowContext(ctx, `SELECT EXISTS (SELECT FROM pg_locks WHERE locktype='advisory' AND objid=9067321 AND NOT granted)`).Scan(&waiting)
			if err != nil {
				t.Fatal(err)
			}
			if waiting {
				break
			}
			select {
			case e := <-done:
				t.Fatalf("did not reach COMMIT: %v", e)
			case <-time.After(25 * time.Millisecond):
			}
		}
		change := func(q string) error {
			tx, e := reviewer.BeginTx(ctx, nil)
			if e != nil {
				return e
			}
			defer tx.Rollback()
			if _, e = tx.ExecContext(ctx, "SET LOCAL lock_timeout='250ms'"); e != nil {
				return e
			}
			if _, e = tx.ExecContext(ctx, q); e != nil {
				return e
			}
			return tx.Commit()
		}
		if e := change("INSERT INTO ynx_review.authority SELECT 'OTHER-public',policy_revision,purpose,chain_id,pk_a,pk_b,active_from,current_height,valid_until_ms FROM ynx_review.authority WHERE authority_ref='PUBLIC-reviewer'"); e != nil {
			t.Fatal("unrelated reviewer blocked", e)
		}
		for _, q := range []string{
			"INSERT INTO ynx_review.withdrawn_decision SELECT revocation_ref FROM ynx_review.decision WHERE authority_ref='PUBLIC-reviewer'",
			"INSERT INTO ynx_review.withdrawn_authority SELECT authority_ref,policy_revision FROM ynx_review.authority",
			"UPDATE ynx_review.authority SET current_height=current_height+1",
		} {
			e := change(q)
			if e == nil {
				if err = gate.Rollback(); err != nil {
					t.Fatal(err)
				}
				result := <-done
				var count int
				if err = ledgerAdmin.QueryRowContext(ctx, "SELECT count(*) FROM public.auth_ide_deployment_v2_registered_currents").Scan(&count); err != nil {
					t.Fatal(err)
				}
				t.Fatalf("review changed during COMMIT: ledger rows=%d, install result=%v", count, result)
			}
			var pg *pq.Error
			if !errors.As(e, &pg) || pg.Code != "55P03" {
				t.Fatalf("not serialized: %v", e)
			}
		}
		if err = gate.Rollback(); err != nil {
			t.Fatal(err)
		}
		if err = <-done; err != nil {
			t.Fatal("install", err)
		}
		t.Log("decision, authority and policy writes serialized through ledger COMMIT")
		if err := host.register(ctx); !errors.Is(err, ErrUnknown) {
			t.Fatal("reentry", err)
		}
	case "observe":
		if err := host.observe(ctx); err != nil {
			t.Fatal("observe", err)
		}
	case "revoked", "changed":
		if err := host.observe(ctx); !errors.Is(err, ErrDenied) {
			t.Fatal("expected denial", phase, err)
		}
	}
}
