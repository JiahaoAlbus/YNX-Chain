//go:build ynx_original_cabi_probe && (darwin || linux)

package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"testing"

	"golang.org/x/sys/unix"
)

// Only the selected public projection and an output digest may leave the
// subprocess. No raw keys are loaded, persisted, exported or sent by parent.
type publicOriginalProbe struct {
	Message, Policy []byte
	Expected        txExpected
	Device, Inode   uint64
	Digest          [32]byte
}

func TestOriginalCABIExit(t *testing.T) {
	if mode := os.Getenv("YNX_TEST_ORIGINAL_CHILD"); mode != "" {
		// The parent passes an existing temporary directory by FD, not by path.
		var s unix.Stat_t
		must(t, unix.Fstat(3, &s))
		c := originalContext{3, uint64(s.Dev), uint64(s.Ino), []byte("4b7ccc4b-cc4e-4f98-b2a3-1f6103ae25fa"), []byte("isolated public review")}
		if mode == "read-only" {
			var p publicOriginalProbe
			must(t, json.NewDecoder(os.Stdin).Decode(&p))
			c.device, c.inode = p.Device, p.Inode
			in := txInputs{p.Message, p.Policy, p.Expected}
			r, code := probeOriginal(in, c, nil, false)
			if p.Digest == sha256.Sum256(nil) {
				if code != txOriginalUnknown || len(r.member) != 0 {
					t.Fatal("unknown not preserved")
				}
			} else if code != txOriginalObserved || r.code != resultOK || r.cleanup != cleanupLogicalComplete || sha256.Sum256(r.member) != p.Digest {
				t.Fatal("cold consumer returned different result")
			}
			return
		}
		if mode != "lost-ack" && mode != "short-write" {
			t.Fatal("unknown child mode")
		}
		in, _, key := transactionFixture(t)
		before := cloneMaterial(key)
		for _, borrow := range []bool{true, false} {
			if borrow {
				if _, code := probeOriginal(in, c, &key, true); code != resultOverlap {
					t.Fatal("overlapping secret output accepted")
				}
			} else if _, code := probeOriginal(in, c, nil, true); code != resultOverlap {
				t.Fatal("overlapping outputs accepted")
			}
		}
		if mode == "short-write" {
			// Force a real partial outcome write after the actual two
			// signatures, verification and logical cleanup, in this child only.
			signal.Ignore(unix.SIGXFSZ)
			var lim unix.Rlimit
			must(t, unix.Getrlimit(unix.RLIMIT_FSIZE, &lim))
			lim.Cur = 128
			must(t, unix.Setrlimit(unix.RLIMIT_FSIZE, &lim))
		}
		r, code := probeOriginal(in, c, &key, false)
		equalMaterial(t, key, before)
		before.Clear()
		if r.code != resultOK || r.cleanup != cleanupLogicalComplete {
			t.Fatalf("producer status %d cleanup %d", r.code, r.cleanup)
		}
		if mode == "short-write" {
			if code != txOriginalUnknown || len(r.member) != 0 {
				t.Fatalf("write failure leaked output: %d", code)
			}
		} else if code != resultOK || len(r.member) == 0 {
			t.Fatalf("new sign %d", code)
		}
		if retry, status := probeOriginal(in, c, &key, false); status != txOriginalUnknown || len(retry.member) != 0 {
			t.Fatal("duplicate entered")
		}
		key.Clear()
		proof := publicOriginalProbe{in.message, in.policy, in.expected, c.device, c.inode, sha256.Sum256(r.member)}
		must(t, json.NewEncoder(os.Stdout).Encode(proof))
		os.Exit(19) // no application journal, ACK, JS or ordinary shutdown
	}
	for _, mode := range []string{"lost-ack", "short-write"} {
		t.Run(mode, func(t *testing.T) {
			dir := t.TempDir()
			must(t, os.Chmod(dir, 0700))
			d, err := os.Open(dir)
			must(t, err)
			child := exec.Command(os.Args[0], "-test.run=^TestOriginalCABIExit$")
			child.ExtraFiles = []*os.File{d}
			child.Env = append(os.Environ(), "YNX_TEST_ORIGINAL_CHILD="+mode)
			public, err := child.Output()
			must(t, d.Close())
			if exit, ok := err.(*exec.ExitError); !ok || exit.ExitCode() != 19 {
				t.Fatalf("unexpected probe exit: %v", err)
			}
			var p publicOriginalProbe
			must(t, json.Unmarshal(bytes.TrimSpace(public), &p))
			in := txInputs{p.Message, p.Policy, p.Expected}
			c := profileForOriginal(t, dir)
			if c.device != p.Device || c.inode != p.Inode {
				t.Fatal("profile changed")
			}
			state := func() map[string][32]byte {
				files, err := os.ReadDir(dir)
				must(t, err)
				sums := map[string][32]byte{}
				for _, f := range files {
					b, err := os.ReadFile(filepath.Join(dir, f.Name()))
					must(t, err)
					sums[f.Name()] = sha256.Sum256(b)
				}
				return sums
			}
			before := state()
			coldDir, err := os.Open(dir)
			must(t, err)
			cold := exec.Command(os.Args[0], "-test.run=^TestOriginalCABIExit$")
			cold.ExtraFiles = []*os.File{coldDir}
			cold.Env = append(os.Environ(), "YNX_TEST_ORIGINAL_CHILD=read-only")
			cold.Stdin = bytes.NewReader(public)
			err = cold.Run()
			must(t, coldDir.Close())
			must(t, err)
			r, code := probeOriginal(in, c, nil, false)
			if mode == "lost-ack" {
				if code != txOriginalObserved || r.code != resultOK || r.cleanup != cleanupLogicalComplete || len(r.member) == 0 || sha256.Sum256(r.member) != p.Digest || len(before) != 3 {
					t.Fatalf("lost original, status %d", code)
				}
				must(t, inspectTransactionMember(transactionPlan(t, in), r.member))
			} else if code != txOriginalUnknown || len(r.member) != 0 || len(before) != 2 {
				t.Fatalf("partial result accepted: %d", code)
			}
			// Another fresh test owner using the same operation in the same
			// directory cannot overwrite the previous owner's claim.
			other, _, key := transactionFixture(t)
			if got, status := probeOriginal(other, c, &key, false); status != txOriginalUnknown || len(got.member) != 0 {
				t.Fatal("operation reused by another owner")
			}
			after := state()
			if len(before) != len(after) {
				t.Fatal("readback wrote new records")
			}
			for f, sum := range before {
				if after[f] != sum {
					t.Fatal("changed original")
				}
			}
		})
	}
}
