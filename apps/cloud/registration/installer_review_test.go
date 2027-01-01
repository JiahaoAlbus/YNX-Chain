//go:build ide_installer_review && ide_ledger_custodian && ide_publisher_review

package developerauthority

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch"
	"github.com/lib/pq"
)

func installInputs() installerOriginals {
	var o installerOriginals
	fields := []*[32]byte{}
	for i := range o.Review {
		fields = append(fields, &o.Review[i])
	}
	fields = append(fields, &o.SourceCurrent, &o.Scope, &o.Project, &o.Publisher, &o.Issuer, &o.LedgerCurrent, &o.SignerProfile, &o.JournalIdentity, &o.SDKPrefix, &o.Overlay, &o.OriginalGroup, &o.PackagedGroup, &o.InstalledImage, &o.SourceID, &o.InstanceID, &o.InstallationID, &o.OperationID, &o.ReceiverRole, &o.SubmitterPrincipal)
	for i, f := range fields {
		for j := range f {
			f[j] = byte(i + 1)
		}
	}
	o.PublisherEpoch = 0x0102030405060708
	o.IssuerEpoch = 0xffeeddbb99887766
	return o
}

func TestSDKFrame(t *testing.T) {
	o := installInputs()
	actual, e := o.binding()
	if e != nil || hex.EncodeToString(actual[:]) != os.Getenv("YNX_REVIEW_SDK_FRAME") {
		t.Fatalf("native binding mismatch: %x %v", actual, e)
	}
	for i := range o.Review {
		changed := o
		changed.Review[i][1] ^= 1
		other, err := changed.binding()
		if err != nil || other == actual {
			t.Fatal("binding", i)
		}
	}
	t.Logf("R3 subject %x", actual)
}

func TestInstallDecisionsPG(t *testing.T) {
	exerciseInstallDecisions(t, nil)
}

func exerciseInstallDecisions(t *testing.T, exercise func(context.Context, installerOriginals, func() *installReview, *sql.DB, [2]installDecision, [2]OriginalVerifierFile)) {
	id := os.Getenv("YNX_REVIEW_QA_CONTAINER")
	if id == "" {
		t.Skip("needs isolated review database")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	connect := func(user string) *sql.DB {
		connector, err := pq.NewConnector("host=127.0.0.1 port=5432 sslmode=disable dbname=public_review user=" + user)
		if err != nil {
			t.Fatal(err)
		}
		connector.Dialer(reviewPipe{id})
		pool := sql.OpenDB(connector)
		t.Cleanup(func() { pool.Close() })
		return pool
	}
	admin := connect("postgres")
	reader := connect("public_reader")
	o := installInputs()
	o.Review[0] = sha256.Sum256([]byte("PUBLIC-operation"))
	binding, e := o.binding()
	if e != nil {
		t.Fatal(e)
	}
	subject := hex.EncodeToString(binding[:])
	var decisions [2]installDecision
	var selected [2]installStatement
	var revoke string
	for i, purpose := range []string{signerInstall, nativeRelease} {
		k, p, err := ynxbatch.KeyGen()
		if err != nil {
			t.Fatal(err)
		}
		defer k.Destroy()
		now := time.Now().UnixMilli()
		c := firstCurrent{chain: bytes.Repeat([]byte{17}, 32), a: p.PKA, b: p.PKB, from: 1, height: 9, authority: hash([]byte("QA-owner-" + purpose)), decision: "QA-" + purpose, revocation: hash([]byte("QA-withdrawal-" + purpose)), policy: "QA-policy", submitter: hex.EncodeToString(o.SubmitterPrincipal[:]), until: now + 600000}
		st := installStatement{Purpose: purpose, Authority: c.authority, Decision: c.decision, Policy: c.policy, Revocation: c.revocation, Submitter: c.submitter, Subject: subject, Issued: now, Expires: c.until}
		batch, err := ynxbatch.BatchSign(k, ynxbatch.Metadata{ChainID: c.chain, Owner: c.authority, Purpose: purpose}, [][]byte{mustIDEJSON(t, st)}, ynxbatch.SignOptions{})
		if err != nil {
			t.Fatal(err)
		}
		defer batch.Discard()
		wire, err := batch.CertificateWire()
		if err != nil {
			t.Fatal(err)
		}
		raw := mustIDEJSON(t, installEnvelope{st, base64.RawURLEncoding.EncodeToString(wire)})
		_, err = admin.ExecContext(ctx, `INSERT INTO ynx_review.authority VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, c.authority, c.policy, purpose, c.chain, c.a, c.b, c.from, c.height, c.until)
		if err != nil {
			t.Fatal(err)
		}
		selected[i] = st
		decisions[i] = installDecision{string(raw), c.commitment(purpose), c.height}
		revoke = c.revocation
	}
	writer, observer := connect("public_intake"), connect("public_observer")
	intake := func() *reviewDesk {
		return &reviewDesk{pool: writer, database: "public_review", login: "public_intake"}
	}
	keys := [2]authorityChoice{{decisions[0].anchor, 9}, {decisions[1].anchor, 9}}
	originals := [2]string{decisions[0].raw, decisions[1].raw}
	makePin := testDecisionFile
	if os.Getenv("YNX_REVIEW_QA_PHASE") == "retain-pair" {
		makePin = persistPublicDecision
	}
	pins := [2]OriginalVerifierFile{makePin(t, originals[0]), makePin(t, originals[1])}
	changed := selected
	changed[0].Submitter = changed[0].Authority
	if intake().installation(ctx, o, changed, keys, pins) == nil {
		t.Fatal("changed selection")
	}
	wrongKeys := keys
	wrongKeys[1].pin = keys[0].pin
	if intake().installation(ctx, o, selected, wrongKeys, pins) == nil {
		t.Fatal("wrong authority")
	}
	var altered installEnvelope
	if !deploymentV2Canonical([]byte(originals[1]), &altered) {
		t.Fatal("test envelope")
	}
	proof, err := base64.RawURLEncoding.DecodeString(altered.Certificate)
	if err != nil {
		t.Fatal(err)
	}
	proof[len(proof)-1] ^= 1
	altered.Certificate = base64.RawURLEncoding.EncodeToString(proof)
	damaged := pins
	damaged[1] = testDecisionFile(t, string(mustIDEJSON(t, altered)))
	if intake().installation(ctx, o, selected, keys, damaged) == nil {
		t.Fatal("altered certificate")
	}
	if _, err = admin.ExecContext(ctx, `ALTER TABLE ynx_review.received ADD CONSTRAINT qa_interrupt CHECK (purpose<>'ide-e11-native-release/v1')`); err != nil {
		t.Fatal(err)
	}
	if err = intake().installation(ctx, o, selected, keys, pins); !errors.Is(err, ErrUnknown) {
		t.Fatal("second receipt", err)
	}
	var n int
	if err = admin.QueryRowContext(ctx, `SELECT (SELECT count(*) FROM ynx_review.decision)+(SELECT count(*) FROM ynx_review.received)`).Scan(&n); err != nil || n != 0 {
		t.Fatal("partial write", err, n)
	}
	if _, err = admin.ExecContext(ctx, `ALTER TABLE ynx_review.received DROP CONSTRAINT qa_interrupt`); err != nil {
		t.Fatal(err)
	}
	once := intake()
	if err = once.installation(ctx, o, selected, keys, pins); err != nil {
		t.Fatal("install intake", err)
	}
	if once.installation(ctx, o, selected, keys, pins) == nil {
		t.Fatal("reentry")
	}
	watch := &reviewDesk{pool: observer, database: "public_review", login: "public_observer", observeOnly: true}
	if err = watch.installation(ctx, o, selected, keys, pins); err != nil {
		t.Fatal("observe pair", err)
	}
	for i, purpose := range []string{signerInstall, nativeRelease} {
		checkOriginalReceipt(t, ctx, reader, purpose, hash([]byte(originals[i])), hex.EncodeToString(o.OperationID[:]))
	}
	t.Log("two decisions verified, second receipt failure rolled back, observed both read-only")
	acquire := func(d [2]installDecision, originals installerOriginals, valid bool) *installReview {
		t.Helper()
		tx, e := reader.BeginTx(ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelReadCommitted})
		if e != nil {
			t.Fatal(e)
		}
		h, e := acquireInstallReview(ctx, tx, "public_review", "public_reader", originals, d)
		if !valid {
			tx.Rollback()
			if e == nil || h != nil {
				t.Fatal("accepted invalid decisions")
			}
			return nil
		}
		if e != nil {
			tx.Rollback()
			t.Fatal(e)
		}
		t.Cleanup(func() { tx.Rollback() })
		return h
	}
	if os.Getenv("YNX_REVIEW_QA_PHASE") == "retain-pair" {
		snapshot := publicPairSelection{Expected: selected, Anchors: [2]string{keys[0].pin, keys[1].pin}}
		snapshot.Pins = pins
		data, e := json.Marshal(snapshot)
		if e != nil {
			t.Fatal(e)
		}
		persistPublicSelection(t, data)
		t.Log("retained original PUBLIC decision pair for a separate process")
	}
	if exercise != nil {
		exercise(ctx, o, func() *installReview { return acquire(decisions, o, true) }, reader, decisions, pins)
		return
	}
	acquire([2]installDecision{decisions[1], decisions[0]}, o, false)
	wrong := decisions
	wrong[0].anchor = wrong[1].anchor
	acquire(wrong, o, false)
	edited := o
	edited.InstalledImage[0] ^= 1
	acquire(decisions, edited, false)
	h := acquire(decisions, o, true)
	views, e := h.current(ctx, o)
	if e != nil || views[0].Subject != subject || views[1].Subject != subject {
		t.Fatal("live pair", e)
	}
	if _, e = h.current(ctx, edited); e == nil {
		t.Fatal("accepted changed image")
	}
	if _, e = h.current(ctx, o); e == nil {
		t.Fatal("revived invalidated lease")
	}
	if e = h.tx.Rollback(); e != nil {
		t.Fatal(e)
	}
	if os.Getenv("YNX_REVIEW_QA_PHASE") == "retain-pair" {
		return
	}
	if _, e = admin.ExecContext(ctx, "INSERT INTO ynx_review.withdrawn_decision VALUES($1)", revoke); e != nil {
		t.Fatal(e)
	}
	acquire(decisions, o, false)
	t.Log("two independently signed test decisions, reversed purposes, wrong anchor, changed image, invalidation and withdrawal checked")
}

// Only public expectations and decision bytes cross the restart. No keys,
// write login, live lease or cached decision result is passed to the reader.
type publicPairSelection struct {
	Expected [2]installStatement
	Anchors  [2]string
	Pins     [2]OriginalVerifierFile
}

func persistPublicDecision(t *testing.T, raw string) OriginalVerifierFile {
	t.Helper()
	dir := os.Getenv("YNX_REVIEW_QA_DIR")
	if !originalVerifierPath(dir) {
		t.Fatal("expected private output")
	}
	f, err := os.CreateTemp(dir, "PUBLIC-retained-")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if _, err = f.WriteString(raw); err != nil {
		t.Fatal(err)
	}
	if err = f.Sync(); err != nil {
		t.Fatal(err)
	}
	return OriginalVerifierFile{Path: f.Name(), SHA256: hash([]byte(raw)), Bytes: int64(len(raw))}
}

func persistPublicSelection(t *testing.T, raw []byte) {
	t.Helper()
	f, err := os.OpenFile(filepath.Join(os.Getenv("YNX_REVIEW_QA_DIR"), "PUBLIC-selection.json"), os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if _, err = f.Write(raw); err != nil {
		t.Fatal(err)
	}
	if err = f.Sync(); err != nil {
		t.Fatal(err)
	}
}

func TestColdInstallPairPG(t *testing.T) {
	phase := os.Getenv("YNX_REVIEW_QA_PHASE")
	id := os.Getenv("YNX_REVIEW_QA_CONTAINER")
	if id == "" {
		t.Skip("isolated QA only")
	}
	if phase != "observe" && phase != "changed" && phase != "revoked" {
		t.Fatal("invalid phase")
	}
	dir := os.Getenv("YNX_REVIEW_QA_DIR")
	if !originalVerifierPath(dir) {
		t.Fatal("expected private output")
	}
	data, e := os.ReadFile(filepath.Join(dir, "PUBLIC-selection.json"))
	var saved publicPairSelection
	if e != nil || json.Unmarshal(data, &saved) != nil {
		t.Fatal("missing PUBLIC expected selection")
	}
	for _, p := range saved.Pins {
		if filepath.Dir(p.Path) != dir {
			t.Fatal("unexpected pin path")
		}
	}
	o := installInputs()
	o.Review[0] = sha256.Sum256([]byte("PUBLIC-operation"))
	keys := [2]authorityChoice{{saved.Anchors[0], 9}, {saved.Anchors[1], 9}}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	c, e := pq.NewConnector("host=127.0.0.1 port=5432 sslmode=disable dbname=public_review user=public_observer")
	if e != nil {
		t.Fatal(e)
	}
	c.Dialer(reviewPipe{id})
	db := sql.OpenDB(c)
	defer db.Close()
	desk := reviewDesk{pool: db, database: "public_review", login: "public_observer", observeOnly: true}
	err := desk.installation(ctx, o, saved.Expected, keys, saved.Pins)
	if phase == "observe" {
		if err != nil {
			t.Fatal("failed cold observation", err)
		}
	} else if phase == "changed" && !errors.Is(err, ErrDenied) || phase == "revoked" && !errors.Is(err, ErrUnknown) {
		t.Fatal("unexpected cold result", phase, err)
	}
	// Independently run the installer consumer on its own restricted role.
	// A successful intake observation alone cannot authorize installation.
	rc, e := pq.NewConnector("host=127.0.0.1 port=5432 sslmode=disable dbname=public_review user=public_reader")
	if e != nil {
		t.Fatal(e)
	}
	rc.Dialer(reviewPipe{id})
	reader := sql.OpenDB(rc)
	defer reader.Close()
	var files heldDecisions
	defer func() {
		var cleanup error
		files.release(&cleanup)
		if cleanup != nil {
			t.Error("cold descriptor release", cleanup)
		}
	}()
	if e := files.openSelected(ctx, saved.Pins[:]...); e != nil {
		t.Fatal("lost original decision files", e)
	}
	var originals [2]installDecision
	for i, raw := range files.raw {
		originals[i] = installDecision{raw, saved.Anchors[i], 9}
	}
	tx, e := reader.BeginTx(ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelReadCommitted})
	if e != nil {
		t.Fatal(e)
	}
	defer tx.Rollback()
	held, e := acquireInstallReview(ctx, tx, "public_review", "public_reader", o, originals)
	if phase == "observe" {
		if e != nil {
			t.Fatal("consumer acquisition", e)
		}
		pair, e := held.current(ctx, o)
		if e != nil || pair != saved.Expected {
			t.Fatal("consumer did not regain exact pair", e)
		}
	} else if e == nil || held != nil {
		t.Fatal("consumer accepted invalidated decisions")
	}
	if e := files.current(ctx); e != nil {
		t.Fatal("changed decision file", e)
	}
	t.Log("cold read-only original pair and independent installer consumer", phase)
}
