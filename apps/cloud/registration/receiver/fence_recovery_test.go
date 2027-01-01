//go:build darwin && arm64 && cgo && ide_installer_review && ide_installer_receiver && ide_publisher_review && ide_ledger_custodian

package developerauthority

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/lib/pq"
)

// Only the disposable cluster created by qa.py. Exercise the real SDK R5
// store without invoking the privileged directory writer or any signer.
func TestSpendCrashPG(t *testing.T) {
	id, phase := os.Getenv("YNX_REVIEW_QA_CONTAINER"), os.Getenv("YNX_REVIEW_QA_PHASE")
	if id == "" || os.Geteuid() == 0 || (phase != "spend-exit" && phase != "recover") {
		t.Fatal("private unprivileged QA only")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	connect := func(user string) *sql.DB {
		c, e := pq.NewConnector("host=127.0.0.1 port=5432 sslmode=disable dbname=public_fence user=" + user)
		if e != nil {
			t.Fatal(e)
		}
		c.Dialer(reviewPipe{id})
		db := sql.OpenDB(c)
		t.Cleanup(func() { db.Close() })
		return db
	}
	dir := os.Getenv("YNX_REVIEW_QA_DIR")
	if !originalVerifierPath(dir) {
		t.Fatal("private output required")
	}
	raw, e := os.ReadFile(filepath.Join(dir, "PUBLIC-selection.json"))
	var saved publicPairSelection
	if e != nil || json.Unmarshal(raw, &saved) != nil {
		t.Fatal("missing decision pair")
	}
	for _, p := range saved.Pins {
		if filepath.Dir(p.Path) != dir {
			t.Fatal("unexpected pin")
		}
	}
	var files heldDecisions
	defer func() {
		var err error
		files.release(&err)
		if err != nil {
			t.Error(err)
		}
	}()
	if e = files.openSelected(ctx, saved.Pins[:]...); e != nil {
		t.Fatal(e)
	}
	var pair installReview
	for i, v := range files.raw {
		pair.decisions[i] = installDecision{v, saved.Anchors[i], 9}
	}
	o := installInputs()
	o.Review[0] = sha256.Sum256([]byte("PUBLIC-operation"))
	a := heldInstallerOriginals{inputs: o, requestID: "PUBLIC-operation", absolute: "/PUBLIC-unused", directory: [32]byte{2}, generation: 1, initial: phase == "spend-exit", record: publicRecord(t, o, &pair)}
	h := receiverCall{ctx: ctx, original: a}
	key, e := h.fenceKey()
	if e != nil {
		t.Fatal(e)
	}
	f := &installerFenceStore{db: "public_fence", readPool: connect("ynx_e11_read"), readLogin: "ynx_e11_read", installation: o.InstallationID, directory: a.directory, generation: a.generation, original: key}
	h.fence = f
	if a.initial {
		f.spendPool, f.spendLogin = connect("ynx_e11_spend"), "ynx_e11_spend"
		if e = h.checkStore(); e != nil {
			t.Fatal(e)
		}
		if e = h.requireUnspent(); !errors.Is(e, ErrUnknown) || errors.Is(e, errSpendWithoutResult) {
			t.Fatal("missing slot treated as fresh or spent", e)
		}
		_, e = connect("postgres").ExecContext(ctx, "INSERT INTO ynx_e11.original_slot(request,operation,subject,record_digest,installation,generation,directory_digest) VALUES($1,$2,$3,$4,$5,$6,$7)", key[0][:], key[1][:], key[2][:], key[3][:], f.installation[:], f.generation, f.directory[:])
		if e != nil {
			t.Fatal(e)
		}
		if e = h.reconcileFence(0); !errors.Is(e, errInstallerFenceUnknown) || errors.Is(e, errSpendWithoutResult) {
			t.Fatal("unspent slot", e)
		}
		if e = h.requireUnspent(); e != nil || f.attempted.Load() {
			t.Fatal("preflight modified original slot", e)
		}
		if e = f.spend(ctx, key); e != nil {
			t.Fatal(e)
		}
		os.Exit(71)
	}
	// A stale initial selection after restart cannot even enter the SDK.
	// Its spender login has already been disabled by the runner.
	stale := receiverCall{ctx: ctx, original: a, fence: &installerFenceStore{
		db: f.db, readPool: f.readPool, readLogin: f.readLogin, installation: f.installation,
		directory: f.directory, generation: f.generation, original: key,
		spendPool: new(sql.DB), spendLogin: "ynx_e11_spend"}}
	stale.original.initial = true
	if e = stale.requireUnspent(); !errors.Is(e, ErrUnknown) || !errors.Is(e, errSpendWithoutResult) || stale.fence.attempted.Load() {
		t.Fatal("re-entered prior spend", e)
	}
	if e = h.reconcileFence(0); !errors.Is(e, ErrUnknown) || !errors.Is(e, errSpendWithoutResult) {
		t.Fatal("expected original spend with no local outcome", e)
	}
	for _, v := range []int{1, 2, 3} {
		if !errors.Is(h.reconcileFence(v), ErrUnknown) {
			t.Fatal("spend alone accepted", v)
		}
	}
	// Even a matching in-memory selection must match every independent SQL field.
	for i := 0; i < 7; i++ {
		wrong := &installerFenceStore{db: f.db, readPool: f.readPool, readLogin: f.readLogin, installation: f.installation, directory: f.directory, generation: f.generation, original: key}
		switch i {
		case 4:
			wrong.installation[0] ^= 1
		case 5:
			wrong.generation++
		case 6:
			wrong.directory[0] ^= 1
		default:
			wrong.original[i][0] ^= 1
		}
		if !errors.Is(wrong.current(ctx, wrong.original), errInstallerFenceUnknown) {
			t.Fatal("accepted changed field", i)
		}
	}
	if f.attempted.Load() || f.spendPool != nil || files.current(ctx) != nil {
		t.Fatal("recovery changed ownership")
	}
}
