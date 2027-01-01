//go:build darwin && arm64 && cgo && ide_installer_review && ide_installer_receiver

package developerauthority

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"database/sql/driver"
	"errors"
	"io"
	"net"
	"os"
	"os/exec"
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

type isolationProbe struct{ sent bool }

func (*isolationProbe) Columns() []string { return []string{"transaction_isolation"} }
func (*isolationProbe) Close() error      { return nil }
func (i *isolationProbe) Next(v []driver.Value) error {
	if i.sent {
		return io.EOF
	}
	i.sent = true
	v[0] = "read committed"
	return nil
}
func (*reviewProbe) QueryContext(_ context.Context, q string, _ []driver.NamedValue) (driver.Rows, error) {
	if q != "SHOW transaction_isolation" {
		panic("unexpected review query")
	}
	return new(isolationProbe), nil
}

func probeDecisions(t *testing.T) (pair [2]selectedDecision) {
	t.Helper()
	dir := os.Getenv("E11_PUBLIC_FILE_ROOT")
	if !originalVerifierPath(dir) {
		t.Fatal("require isolated QA files")
	}
	for i, raw := range []string{"PUBLIC-install", "PUBLIC-native"} {
		f, e := os.CreateTemp(dir, "PUBLIC-")
		if e != nil {
			t.Fatal(e)
		}
		t.Cleanup(func() { os.Remove(f.Name()) })
		n, e := f.WriteString(raw)
		if cerr := f.Close(); e != nil || cerr != nil {
			t.Fatal(e, cerr)
		}
		pair[i].pin = OriginalVerifierFile{Path: f.Name(), Bytes: int64(n), SHA256: hash([]byte(raw))}
	}
	return pair
}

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
	return &installerHostLease{decisions: probeDecisions(t), selected: a, custody: p, fence: f, reviewPool: pool, database: "PUBLIC", reader: "PUBLIC"}, p, probe
}

func testOperator(t *testing.T, owner originalInstallCustody) *retainedPeer {
	t.Helper()
	d, e := os.MkdirTemp("/private/tmp", "ynx-operator-")
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { os.Remove(d) })
	addr := &net.UnixAddr{Name: d + "/op", Net: "unix"}
	l, e := net.ListenUnix("unix", addr)
	if e != nil {
		t.Fatal(e)
	}
	defer l.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	child := exec.CommandContext(ctx, "node", "-e", `require("node:net").connect(process.argv[1]).resume()`, addr.Name)
	if e := child.Start(); e != nil {
		cancel()
		t.Fatal(e)
	}
	t.Cleanup(func() {
		defer cancel()
		if e := child.Wait(); e != nil {
			t.Error(e)
		}
	})
	l.SetDeadline(time.Now().Add(3 * time.Second))
	c, e := l.AcceptUnix()
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { c.Close() })
	pin, e := observeMacPeer(c)
	if e != nil {
		t.Fatal(e)
	}
	return &retainedPeer{conn: c, expected: pin, owner: owner, initialOperator: true}
}

func TestInstallerHostLease(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Fatal("unprivileged only")
	}
	for _, mode := range []string{"parallel", "generation", "record", "read-on-initial", "shared-pool", "cancel", "missing-decisions", "no-peer", "read-peer", "changed-process", "operator-on-read"} {
		t.Run(mode, func(t *testing.T) {
			h, p, probe := testHost(t)
			var peer *retainedPeer
			if mode != "no-peer" {
				peer = testOperator(t, p)
				h.custody = peer
			}
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			run := h.install
			wantTx := 0
			switch mode {
			case "parallel", "missing-decisions":
				wantTx = 1
			case "read-peer":
				peer.initialOperator = false
			case "operator-on-read":
				h.selected.initial = false
				p.held = h.selected
				h.fence.spendLogin = ""
				h.fence.spendPool = nil
				run = h.serveRead
			case "changed-process":
				peer.expected.audit[0] ^= 1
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
			if peer != nil {
				if !errors.Is(peer.conn.SetDeadline(time.Now()), net.ErrClosed) {
					t.Fatal("stream retained")
				}
				if !peer.closed {
					t.Fatal("lease retained")
				}
			}
			if wantTx == 1 {
				pinned, ok := peer.owner.(*selectedInstallation)
				if !ok || len(pinned.held.files) != 0 || pinned.held.raw != [2]string{} || pinned.selected != h.selected || pinned.originalInstallCustody != p || p.reads != 1 {
					t.Fatal("wrong lease pinned")
				}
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

func TestOperatorStreamIsNotReader(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Fatal("unprivileged only")
	}
	h, owner, _ := testHost(t)
	peer := testOperator(t, owner)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	r := originalInstaller{custody: peer}
	err := r.serveReservationRead(ctx, h.selected.requestID)
	if !errors.Is(err, ErrDenied) || ctx.Err() != nil || owner.reads != 0 || owner.releases != 1 || !peer.closed || !errors.Is(peer.conn.SetDeadline(time.Now()), net.ErrClosed) {
		t.Fatal("operator channel admitted or not released", err)
	}
}

type selectionProbe struct {
	live            operatorSelection
	reads, releases int
	cleanup         error
}

func (p *selectionProbe) currentSelection(context.Context) (operatorSelection, error) {
	p.reads++
	return p.live, nil
}
func (p *selectionProbe) releaseSelection() error {
	p.releases++
	return p.cleanup
}

// The process is real. Its pins and application custody are PUBLIC test
// inputs. The SQL probe has no decisions and cannot authorize an install.
func TestOperatorIntake(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Fatal("unprivileged only")
	}
	for _, mode := range []string{"initial", "observe", "read-spend", "wrong-channel", "wrong-entry", "changed-review", "changed-fence", "changed-operation", "wrong-slot", "cleanup", "no-deadline", "concurrent"} {
		t.Run(mode, func(t *testing.T) {
			h, owner, probe := testHost(t)
			p := testOperator(t, owner)
			s := operatorSelection{decisions: h.decisions, original: h.selected, expected: p.expected, operatorChannel: true, slot: h.fence.original,
				review: h.reviewPool, read: h.fence.readPool, spend: h.fence.spendPool, reviewDB: h.database, reviewer: h.reader, fenceDB: h.fence.db}
			if mode == "observe" || mode == "read-spend" {
				s.original.initial = false
				s.operatorChannel = false
				if mode == "observe" {
					s.spend = nil
				}
			}
			if mode == "wrong-channel" {
				s.operatorChannel = false
			}
			if mode == "wrong-slot" {
				s.slot[3][1] ^= 1
			}
			admission := &selectionProbe{live: s}
			op := &installerOperator{selected: s, stream: p.conn, admission: admission}
			run := op.installSelected
			if !s.original.initial || mode == "wrong-entry" {
				run = op.observeSelected
			}
			var ctx context.Context
			ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
			defer cancel()
			wantTx, wantCurrent, n := 0, 0, 1
			switch mode {
			case "initial", "observe", "concurrent", "cleanup":
				wantTx, wantCurrent = 1, 1
				if mode == "concurrent" {
					n = 10
				}
				if mode == "cleanup" {
					admission.cleanup = errors.New("PUBLIC cleanup")
				}
			case "changed-review":
				admission.live.decisions[1].height++
				wantCurrent = 1
			case "changed-fence":
				admission.live.read = new(sql.DB)
				wantCurrent = 1
			case "changed-operation":
				admission.live.original.inputs.OperationID[0] ^= 1
				wantCurrent = 1
			case "no-deadline":
				ctx = context.Background()
			}
			results := make(chan error, n)
			for i := 0; i < n; i++ {
				go func() { results <- run(ctx) }()
			}
			denied := 0
			for i := 0; i < n; i++ {
				e := <-results
				if errors.Is(e, ErrDenied) {
					denied++
				} else if !errors.Is(e, ErrUnknown) {
					t.Fatal(e)
				}
				if mode == "cleanup" && (!errors.Is(e, ErrUnknown) || !errors.Is(e, admission.cleanup)) {
					t.Fatal(e)
				}
			}
			if mode == "wrong-slot" {
				if denied != 0 {
					t.Fatal("slot conflict not UNKNOWN")
				}
			} else if denied != 1 {
				t.Fatal(denied)
			}
			if probe.begins != wantTx || probe.rollbacks != wantTx || admission.reads != wantCurrent || admission.releases != 1 {
				t.Fatal(probe.begins, probe.rollbacks, admission.reads, admission.releases)
			}
			if !errors.Is(op.observeSelected(ctx), ErrUnknown) || op.stream != nil || op.admission != nil || op.selected != (operatorSelection{}) || !errors.Is(p.conn.SetDeadline(time.Now()), net.ErrClosed) {
				t.Fatal("retained or reused operation")
			}
		})
	}
}
