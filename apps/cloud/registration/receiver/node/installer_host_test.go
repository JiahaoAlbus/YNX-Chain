//go:build darwin && arm64 && cgo && ide_installer_review && ide_installer_receiver

package developerauthority

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"database/sql/driver"
	"errors"
	"os"
	"sync"
	"testing"
	"time"
)

// No socket to a database. Observe the actual database/sql lifecycle up
// to rejection of a missing independent decision pair.
type reviewProbe struct {
	driver.Conn
	opts              driver.TxOptions
	begins, rollbacks int
}

func (p *reviewProbe) Connect(context.Context) (driver.Conn, error) { return p, nil }
func (p *reviewProbe) Driver() driver.Driver                        { return nil }
func (p *reviewProbe) Close() error                                 { return nil }
func (p *reviewProbe) BeginTx(_ context.Context, o driver.TxOptions) (driver.Tx, error) {
	p.opts = o
	p.begins++
	return p, nil
}
func (p *reviewProbe) Commit() error   { panic("review cannot commit") }
func (p *reviewProbe) Rollback() error { p.rollbacks++; return nil }

func testHost(t *testing.T) (*installerHostLease, *nodePublicOwner, *reviewProbe) {
	t.Helper()
	id := "PUBLIC-IDE<&>"
	x := [32]byte{1}
	o := installerOriginals{SourceCurrent: x, Scope: x, Project: x, Publisher: x, Issuer: [32]byte{2}, LedgerCurrent: x,
		SignerProfile: x, JournalIdentity: x, SDKPrefix: x, Overlay: x, OriginalGroup: x, PackagedGroup: x, InstalledImage: x,
		SourceID: x, InstanceID: x, InstallationID: x, OperationID: x, ReceiverRole: x, SubmitterPrincipal: x, PublisherEpoch: 1, IssuerEpoch: 1}
	for i := range o.Review {
		o.Review[i] = x
	}
	o.Review[0] = sha256.Sum256([]byte(id))
	a := heldInstallerOriginals{inputs: o, requestID: id, directory: x, record: x, absolute: "/PUBLIC-unused", generation: 1, initial: true}
	p := &nodePublicOwner{held: a}
	probe := new(reviewProbe)
	pool := sql.OpenDB(probe)
	t.Cleanup(func() { pool.Close() })
	key, e := (&receiverCall{original: a}).fenceKey()
	if e != nil {
		t.Fatal(e)
	}
	f := &installerFenceStore{db: "PUBLIC", readLogin: "ynx_e11_read", spendLogin: "ynx_e11_spend", readPool: new(sql.DB), spendPool: new(sql.DB), installation: x, directory: x, generation: 1, original: key}
	return &installerHostLease{selected: a, custody: p, fence: f, reviewPool: pool, database: "PUBLIC", reader: "PUBLIC"}, p, probe
}

func TestInstallerHostLease(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Fatal("unprivileged only")
	}
	for _, mode := range []string{"parallel", "generation", "record", "read-on-initial", "shared-pool", "cancel", "missing-decisions"} {
		t.Run(mode, func(t *testing.T) {
			h, p, probe := testHost(t)
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			run := h.install
			wantTx := 0
			switch mode {
			case "parallel", "missing-decisions":
				wantTx = 1
			case "generation":
				p.held.generation++
			case "record":
				p.held.record[5]++
			case "shared-pool":
				h.fence.readPool = h.reviewPool
			case "read-on-initial":
				run = h.serveRead
			case "cancel":
				cancel()
			}
			var wg sync.WaitGroup
			n := 1
			if mode == "parallel" {
				n = 12
			}
			outcomes := make(chan error, n)
			for i := 0; i < n; i++ {
				wg.Add(1)
				go func() { defer wg.Done(); outcomes <- run(ctx) }()
			}
			wg.Wait()
			close(outcomes)
			denied := 0
			for e := range outcomes {
				if errors.Is(e, ErrDenied) {
					denied++
				} else if !errors.Is(e, ErrUnknown) {
					t.Fatal("unexpected outcome", e)
				}
			}
			if denied != 1 || p.releases != 1 || probe.begins != wantTx || probe.rollbacks != wantTx || h.fence.attempted.Load() {
				t.Fatal(denied, p.releases, probe.begins, probe.rollbacks)
			}
			if wantTx == 1 && (!probe.opts.ReadOnly || probe.opts.Isolation != driver.IsolationLevel(sql.LevelReadCommitted)) {
				t.Fatal(probe.opts)
			}
			if !errors.Is(h.install(ctx), ErrUnknown) || p.releases != 1 {
				t.Fatal("repeated lease")
			}
		})
	}
}
