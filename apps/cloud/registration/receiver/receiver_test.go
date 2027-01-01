//go:build darwin && arm64 && cgo && ide_installer_review && ide_installer_receiver && ide_publisher_review && ide_ledger_custodian

package developerauthority

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// Test-only peer supplying PUBLIC facts. Never run under a privileged identity.
type publicInstaller struct {
	held                      heldInstallerOriginals
	reads, releases, changeAt int
	cleanup                   error
	onRelease                 context.CancelFunc
}

func (p *publicInstaller) currentInstallerOriginals(ctx context.Context) (heldInstallerOriginals, error) {
	p.reads++
	if p.reads == p.changeAt {
		p.held.directory[0] ^= 1
	}
	return p.held, ctx.Err()
}
func (p *publicInstaller) releaseInstallerOriginals() error {
	p.releases++
	if p.onRelease != nil {
		p.onRelease()
	}
	return p.cleanup
}

// PUBLIC vector only. A real host must already hold this value before
// opening the receiver and must never derive it from an applicant.
func publicRecord(t *testing.T, o installerOriginals, h *installReview) [32]byte {
	subject, e := o.binding()
	if e != nil {
		t.Fatal(e)
	}
	sum := sha256.New()
	sum.Write([]byte("YNX-E11-SIGNER-REGISTRATION/v2\x00"))
	for _, v := range [18][32]byte{o.Review[0], o.reviewHash(), o.SourceCurrent, o.Scope, o.Project, o.Publisher, o.Issuer, o.LedgerCurrent, sha256.Sum256([]byte(h.decisions[0].raw)), sha256.Sum256([]byte(h.decisions[1].raw)), o.SignerProfile, o.JournalIdentity, o.SDKPrefix, o.Overlay, o.OriginalGroup, o.PackagedGroup, o.InstalledImage, subject} {
		sum.Write(v[:])
	}
	return [32]byte(sum.Sum(nil))
}

// The same PUBLIC pair travels from PostgreSQL through the protected
// operator and native binding. No privileged installation is possible.
type publicApplicationLease struct {
	selected        operatorSelection
	onCheck         func(int)
	reads, releases int
}

func (p *publicApplicationLease) currentInstallerOriginals(ctx context.Context) (heldInstallerOriginals, error) {
	p.reads++
	if p.onCheck != nil {
		p.onCheck(p.reads)
	}
	return p.selected.original, ctx.Err()
}
func (p *publicApplicationLease) releaseInstallerOriginals() error {
	p.releases++
	if p.onCheck != nil {
		p.onCheck(-1)
	}
	return nil
}

func TestHeldInstallerPG(t *testing.T) {
	if os.Geteuid() == 0 || os.Getenv("YNX_REVIEW_QA_CONTAINER") == "" {
		t.Fatal("only unprivileged isolated QA")
	}
	t.Run("MacPeer", exercisePeer)
	exerciseInstallDecisions(t, func(ctx context.Context, o installerOriginals, acquire func() *installReview, reader *sql.DB, decisions [2]installDecision, pins [2]OriginalVerifierFile) {
		review := o.reviewHash()
		req := hex.EncodeToString(o.Review[0][:])
		digest := hex.EncodeToString(review[:])
		for _, mode := range []string{"operator", "read", "replace", "edit", "remove-at-release", "swap-approvals", "swapped-application", "wrong-record"} {
			t.Run("reviewed-host-"+mode, func(t *testing.T) {
				frame := append([]byte("E11READ1"), o.Review[0][:]...)
				frame = append(frame, review[:]...)
				channel := "operator"
				if mode == "read" {
					channel = "read"
				}
				peerCase(t, channel, frame, func(c *net.UnixConn, pin macPeerFacts) {
					a := heldInstallerOriginals{inputs: o, requestID: "PUBLIC-operation", absolute: "/PUBLIC-unused", directory: [32]byte{2}, generation: 1, initial: channel == "operator"}
					a.record = publicRecord(t, o, &installReview{decisions: decisions})
					slot, e := (&receiverCall{original: a}).fenceKey()
					if e != nil {
						t.Fatal(e)
					}
					// Deliberately unconnected store handles. Neither role may reach the
					// spend store before the actual process privilege check.
					var sources [2]selectedDecision
					for i, v := range decisions {
						sources[i] = selectedDecision{pin: pins[i], anchor: v.anchor, height: v.height}
					}
					s := operatorSelection{original: a, expected: pin, operatorChannel: a.initial, slot: slot, decisions: sources, review: reader, read: new(sql.DB), reviewDB: "public_review", reviewer: "public_reader", fenceDB: "PUBLIC-unused"}
					if a.initial {
						s.spend = new(sql.DB)
					}
					wantReads := 7
					fault := mode != "read" && mode != "operator"
					if fault {
						s.decisions[1].pin = testDecisionFile(t, decisions[1].raw)
					}
					admission := &publicApplicationLease{selected: s}
					if fault {
						path := s.decisions[1].pin.Path
						switch mode {
						case "swap-approvals":
							s.decisions[0], s.decisions[1] = s.decisions[1], s.decisions[0]
							wantReads = 1
						case "swapped-application":
							wantReads = 2
						case "wrong-record":
							s.original.record[0] ^= 1
							s.slot[3] = s.original.record
							admission.selected.original = s.original
							wantReads = 1
						}
						if mode == "replace" {
							wantReads = 2
						}
						if mode == "edit" {
							wantReads = 4
						}
						admission.onCheck = func(read int) {
							var e error
							switch {
							case mode == "swapped-application" && read == 2:
								admission.selected.original.inputs.SourceCurrent[0] ^= 1
							case mode == "replace" && read == 2:
								copy := testDecisionFile(t, decisions[1].raw)
								e = os.Rename(copy.Path, path)
							case mode == "edit" && read == 4:
								data := []byte(decisions[1].raw)
								data[0] ^= 1
								e = os.WriteFile(path, data, 0600)
							case mode == "remove-at-release" && read == -1:
								e = os.Remove(path)
							}
							if e != nil {
								t.Fatal(e)
							}
						}
					}
					op := retainInstallerOperator(s, admission, c)
					run := op.observeSelected
					if a.initial {
						run = op.installSelected
					}
					err := run(ctx)
					if (!fault && !errors.Is(err, ErrDenied)) || errors.Is(err, ErrUnknown) != fault || admission.reads != wantReads || admission.releases != 1 || reader.Stats().InUse != 0 {
						t.Fatal(mode, err, admission.reads, admission.releases, reader.Stats().InUse)
					}
					if !errors.Is(run(ctx), ErrUnknown) || admission.releases != 1 {
						t.Fatal("second dispatch")
					}
					t.Log("reviewed host", mode, "checks", admission.reads, "unknown", errors.Is(err, ErrUnknown))
				})
			})
		}
		for _, mode := range []string{"read", "wrongID", "wrongReview", "writeCommand", "duplex", "withdraw", "changedPeer", "unprivileged"} {
			t.Run("wire-"+mode, func(t *testing.T) {
				frame := append([]byte("E11READ1"), o.Review[0][:]...)
				frame = append(frame, review[:]...)
				switch mode {
				case "wrongID":
					frame[8] ^= 1
				case "wrongReview":
					frame[40] ^= 1
				case "writeCommand":
					copy(frame, "E11WRITE")
				}
				peerCase(t, mode, frame, func(c *net.UnixConn, pin macPeerFacts) {
					p := &publicInstaller{held: heldInstallerOriginals{inputs: o, requestID: "PUBLIC-operation", absolute: "/PUBLIC-unused", directory: [32]byte{2}}}
					r := &originalInstaller{reviews: acquire(), custody: &retainedPeer{conn: c, expected: pin, owner: p}}
					p.held.record = publicRecord(t, o, r.reviews)
					err := r.serveReservationRead(ctx, p.held.requestID)
					want := map[string]int{"read": 5, "wrongReview": 1, "duplex": 5, "withdraw": 5}[mode]
					if (mode != "changedPeer" && mode != "unprivileged" && !errors.Is(err, ErrDenied)) || err == nil || p.reads != want || p.releases != 1 {
						t.Fatal(mode, err, p.reads, p.releases)
					}
					if !errors.Is(r.serveReservationRead(ctx, p.held.requestID), ErrUnknown) || p.releases != 1 {
						t.Fatal("duplicate dispatch")
					}
				})
			})
		}
		for _, name := range []string{"read", "write", "changed", "wrongReview", "purpose", "cancel", "cleanup", "cancelAtRelease", "expiryAtRelease", "mismatchedRecord"} {
			p := &publicInstaller{held: heldInstallerOriginals{inputs: o, requestID: "PUBLIC-operation", absolute: "/PUBLIC-unused", directory: [32]byte{2}, initial: name == "write" || name == "purpose"}}
			r := &originalInstaller{custody: p, reviews: acquire()}
			p.held.record = publicRecord(t, o, r.reviews)
			if name == "mismatchedRecord" {
				p.held.record[15] ^= 1
			}
			sub, stop := context.WithCancel(ctx)
			input := digest
			switch name {
			case "wrongReview":
				input = req
			case "changed":
				p.changeAt = 4
			case "cancel":
				stop()
			case "expiryAtRelease":
				p.onRelease = func() { r.reviews.mu.Lock(); defer r.reviews.mu.Unlock(); r.reviews.until = r.reviews.floor }
			case "cancelAtRelease":
				p.onRelease = stop
			case "cleanup":
				p.cleanup = errors.New("PUBLIC cleanup")
			}
			var result reservationRead
			var err error
			if name == "write" {
				err = r.installOriginalSigner(sub, p.held.requestID, req, input)
			} else {
				result, err = r.inspectSignerReservation(sub, p.held.requestID, req, input)
			}
			stop()
			if err == nil || p.releases != 1 || result.Recovery == "registrationObserved" {
				t.Fatal(name, err, p.releases, result.Recovery)
			}
			switch name {
			case "mismatchedRecord":
				if p.reads != 3 || result.Recovery != "unknown" || !errors.Is(err, ErrUnknown) {
					t.Fatal(name, p.reads, result.Recovery, err)
				}
			case "read", "write":
				if p.reads != 5 || !errors.Is(err, ErrDenied) {
					t.Fatal(name, p.reads, err)
				}
				if name == "read" && (result.RequestID != p.held.requestID || result.RequestSHA != req || result.ReviewSHA != digest || result.Recovery != "unavailable") {
					t.Fatal("read binding", result)
				}
			case "changed":
				if p.reads != 4 || !errors.Is(err, ErrUnknown) {
					t.Fatal(name, p.reads, err)
				}
			case "cancel":
				if p.reads != 0 {
					t.Fatal(name)
				}
			case "wrongReview", "purpose":
				if p.reads != 1 {
					t.Fatal(name)
				}
			case "expiryAtRelease":
				if result.Recovery != "unknown" || !errors.Is(err, ErrUnknown) || result.RequestID != p.held.requestID {
					t.Fatal(name, result.Recovery, err)
				}
			case "cancelAtRelease":
				if result.Recovery != "unknown" || !errors.Is(err, context.Canceled) || !errors.Is(err, ErrUnknown) || result.RequestID != p.held.requestID || result.RequestSHA != req || result.ReviewSHA != digest {
					t.Fatal(name, result.Recovery, err)
				}
			case "cleanup":
				if result.Recovery != "unknown" || result.RequestID != p.held.requestID || result.RequestSHA != req || result.ReviewSHA != digest || !errors.Is(err, p.cleanup) || !errors.Is(err, ErrUnknown) {
					t.Fatal(name, err)
				}
			}
			if _, e := r.inspectSignerReservation(ctx, p.held.requestID, req, digest); !errors.Is(e, ErrUnknown) || p.releases != 1 {
				t.Fatal("reentry", name)
			}
			t.Log(name, "current reads", p.reads, "release", p.releases)
		}
	})
}

// Child is a different process of the actual test binary. No production
// appointment is derived from its signature or from its observed identity.
func TestPeerChild(t *testing.T) {
	path := os.Getenv("YNX_PUBLIC_TEST_PEER")
	if path == "" || os.Geteuid() == 0 {
		t.Skip("only isolated peer child")
	}
	c, err := net.DialTimeout("unix", path, 3*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if mode := os.Getenv("YNX_PUBLIC_WIRE"); mode != "" {
		frame := make([]byte, 72)
		if _, err = io.ReadFull(os.Stdin, frame); err != nil {
			t.Fatal(err)
		}
		if mode == "operator" {
			var single [1]byte
			if n, e := c.Read(single[:]); n != 0 || e != io.EOF {
				t.Fatal("unexpected operator traffic")
			}
			return
		}
		if mode == "duplex" || mode == "withdraw" || mode == "changedPeer" || mode == "unprivileged" {
			conn := c.(*net.UnixConn)
			facts, e := observeMacPeer(conn)
			if e != nil {
				t.Fatal(e)
			}
			if mode == "changedPeer" {
				facts.audit[1] ^= 1
			}
			checks := 0
			r := reservationReader{installer: facts, current: func(context.Context) error {
				checks++
				if mode == "withdraw" && checks == 2 {
					return ErrDenied
				}
				return nil
			}}
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			inspect := r.exchange
			if mode == "unprivileged" {
				inspect = r.inspect
			}
			row, e := inspect(ctx, conn, "PUBLIC-operation", [32]byte(frame[40:]))
			if mode == "duplex" {
				if e != nil || checks != 3 || row.Recovery != "unavailable" {
					t.Fatal("duplex", row, e, checks)
				}
			} else if e == nil || row != (reservationRead{}) || checks != map[string]int{"changedPeer": 1, "withdraw": 2, "unprivileged": 0}[mode] {
				t.Fatal(mode, e, checks)
			}
			return
		}
		if _, err = c.Write(frame); err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(io.LimitReader(c, 1024))
		if err != nil {
			t.Fatal(err)
		}
		if mode != "read" {
			if len(data) != 0 {
				t.Fatal("unexpected response")
			}
			return
		}
		var result reservationRead
		if json.Unmarshal(data, &result) != nil || result != (reservationRead{"PUBLIC-operation", hex.EncodeToString(frame[8:40]), hex.EncodeToString(frame[40:]), "unavailable"}) {
			t.Fatal("unexpected read result")
		}
		return
	}
	if _, err = io.Copy(io.Discard, os.Stdin); err != nil {
		t.Fatal(err)
	}
}

func exercisePeer(t *testing.T) { peerCase(t, "", nil, nil) }
func peerCase(t *testing.T, mode string, frame []byte, serve func(*net.UnixConn, macPeerFacts)) {
	dir, err := os.MkdirTemp("/private/tmp", "e11-peer-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.Remove(dir)
	path := filepath.Join(dir, "control")
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(ctx, exe, "-test.run=^TestPeerChild$")
	cmd.Env = append(os.Environ(), "YNX_PUBLIC_TEST_PEER="+path, "YNX_PUBLIC_WIRE="+mode)
	input, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if cmd.ProcessState == nil {
			input.Close()
			cmd.Wait()
		}
	}()
	listener.SetDeadline(time.Now().Add(6 * time.Second))
	c, err := listener.AcceptUnix()
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	pin, err := observeMacPeer(c)
	if err != nil || pin.uid != uint32(os.Geteuid()) {
		t.Fatal("peer identity", err)
	}
	if mode != "" {
		if _, err = input.Write(frame); err != nil {
			t.Fatal(err)
		}
		input.Close()
		serve(c, pin)
		if err = cmd.Wait(); err != nil {
			t.Fatal(err)
		}
		return
	}
	base := &publicInstaller{held: heldInstallerOriginals{requestID: "public"}}
	p := retainedPeer{conn: c, expected: pin, owner: base}
	if got, e := p.currentInstallerOriginals(ctx); e != nil || got != base.held || base.reads != 1 {
		t.Fatal("live", e)
	}
	wrong := pin
	wrong.cdhash[1] ^= 1
	mismatch := retainedPeer{conn: c, expected: wrong, owner: base}
	if _, e := mismatch.currentInstallerOriginals(ctx); e == nil || base.reads != 1 {
		t.Fatal("wrong code")
	}
	mismatch.expected = pin
	if _, e := mismatch.currentInstallerOriginals(ctx); e == nil {
		t.Fatal("revived lease")
	}
	if e := input.Close(); e != nil {
		t.Fatal(e)
	}
	if e := cmd.Wait(); e != nil {
		t.Fatal(e)
	}
	if _, e := p.currentInstallerOriginals(ctx); e == nil || base.reads != 1 {
		t.Fatal("exited peer")
	}
	if p.releaseInstallerOriginals() != nil || p.releaseInstallerOriginals() == nil || base.releases != 1 {
		t.Fatal("release")
	}
}
