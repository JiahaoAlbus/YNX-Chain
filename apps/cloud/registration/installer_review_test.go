//go:build ide_installer_review && ide_ledger_custodian && ide_publisher_review

package developerauthority

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"os"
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

func exerciseInstallDecisions(t *testing.T, exercise func(context.Context, installerOriginals, func() *installReview)) {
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
		_, err = admin.ExecContext(ctx, `INSERT INTO ynx_review.decision VALUES($1,$2,$3,$4,$5,$6,$7)`, hash(raw), c.authority, c.policy, c.decision, c.revocation, c.submitter, c.until)
		if err != nil {
			t.Fatal(err)
		}
		decisions[i] = installDecision{string(raw), c.commitment(purpose), c.height}
		revoke = c.revocation
	}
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
	if exercise != nil {
		exercise(ctx, o, func() *installReview { return acquire(decisions, o, true) })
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
	if _, e = admin.ExecContext(ctx, "INSERT INTO ynx_review.withdrawn_decision VALUES($1)", revoke); e != nil {
		t.Fatal(e)
	}
	acquire(decisions, o, false)
	t.Log("two independently signed test decisions, reversed purposes, wrong anchor, changed image, invalidation and withdrawal checked")
}
