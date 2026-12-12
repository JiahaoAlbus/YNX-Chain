//go:build darwin || linux

package main

import (
	"bytes"
	"crypto/sha256"
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/sys/unix"
)

func profileForOriginal(t *testing.T, dir string) originalContext {
	t.Helper()
	fd, err := unix.Open(dir, unix.O_DIRECTORY|unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	must(t, err)
	t.Cleanup(func() { must(t, unix.Close(fd)) })
	var s unix.Stat_t
	must(t, unix.Fstat(fd, &s))
	return originalContext{fd, uint64(s.Dev), uint64(s.Ino), []byte("4b7ccc4b-cc4e-4f98-b2a3-1f6103ae25fa"), []byte("isolated public review")}
}

func TestOriginalSingleWinnerAndBinding(t *testing.T) {
	in, _, keys := transactionFixture(t)
	dir := t.TempDir()
	must(t, os.Chmod(dir, 0700))
	c := profileForOriginal(t, dir)
	if _, code := originalTransaction(in, c, nil); code != txOriginalUnknown {
		t.Fatal("cold absence released")
	}
	_, _, wrong := transactionFixture(t)
	wrong.PKA, wrong.PKB = keys.PKA, keys.PKB
	if _, code := originalTransaction(in, c, &wrong); code != resultKeyMaterial {
		t.Fatal("wrong key admitted")
	}
	entries, err := os.ReadDir(dir)
	must(t, err)
	if len(entries) != 0 {
		t.Fatal("read/key mismatch modified profile")
	}
	type answer struct {
		r    originalResult
		code resultCode
	}
	results := make(chan answer, 3)
	for range 3 {
		go func() { r, code := originalTransaction(in, c, &keys); results <- answer{r, code} }()
	}
	var original []byte
	for range 3 {
		a := <-results
		switch a.code {
		case resultOK:
			if original != nil || a.r.code != resultOK || a.r.cleanup != cleanupLogicalComplete || len(a.r.member) == 0 {
				t.Fatal("multiple winners or bad output")
			}
			original = a.r.member
		case txOriginalUnknown:
			if len(a.r.member) != 0 {
				t.Fatal("duplicate released bytes")
			}
		default:
			t.Fatalf("unexpected result %d", a.code)
		}
	}
	if len(original) == 0 {
		t.Fatal("no winner")
	}
	checkUnknown := func(x txInputs, p originalContext) {
		t.Helper()
		r, code := originalTransaction(x, p, nil)
		if code != txOriginalUnknown || len(r.member) != 0 {
			t.Fatalf("wrong identity accepted: %d", code)
		}
	}
	p := c
	p.review = []byte("other review")
	checkUnknown(in, p)
	if _, code := originalTransaction(in, p, &keys); code != txOriginalUnknown {
		t.Fatal("changed review re-entered")
	}
	p = c
	p.operation = []byte("other_operation")
	checkUnknown(in, p)
	p = c
	p.inode++
	checkUnknown(in, p)
	p = c
	p.device++
	checkUnknown(in, p)
	other := profileForOriginal(t, t.TempDir())
	p = c
	p.fd = other.fd
	checkUnknown(in, p)
	changed := in
	changed.expected.ExecutionHeight = "8"
	checkUnknown(changed, c)
	r, code := originalTransaction(in, c, nil)
	if code != txOriginalObserved || !bytes.Equal(original, r.member) {
		t.Fatal("original changed")
	}
	for _, entry := range mustReadProfile(t, dir) {
		path := filepath.Join(dir, entry.Name())
		b, err := os.ReadFile(path)
		must(t, err)
		if bytes.Contains(b, keys.PKCS8A) || bytes.Contains(b, keys.PKCS8B) || bytes.Contains(b, c.review) || bytes.Contains(b, in.policy) {
			t.Fatal("private input or review/policy copied")
		}
	}
	// Re-hash a corrupted public member: storage integrity alone must not
	// replace live verification of both signatures and the exact message.
	base, _ := originalNames(c, in)
	file := filepath.Join(dir, base)
	wire, err := os.ReadFile(file + ".outcome")
	must(t, err)
	wire[len(wire)-1] ^= 1
	sum := sha256.Sum256(wire)
	must(t, os.WriteFile(file+".outcome", wire, 0600))
	must(t, os.WriteFile(file+".seal", sum[:], 0600))
	checkUnknown(in, c)
	if _, code := originalTransaction(in, c, &keys); code != txOriginalUnknown {
		t.Fatal("damaged operation re-entered")
	}
}

func mustReadProfile(t *testing.T, dir string) []os.DirEntry {
	t.Helper()
	entries, err := os.ReadDir(dir)
	must(t, err)
	if len(entries) != 3 {
		t.Fatal("unexpected profile size")
	}
	return entries
}

func TestOriginalNeverAdoptsExistingOrAmbiguousFiles(t *testing.T) {
	in, _, key := transactionFixture(t)
	for _, name := range []string{"prior-claim", "orphan", "seal", "symlink", "wrong-mode"} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			must(t, os.Chmod(dir, 0700))
			c := profileForOriginal(t, dir)
			base, _ := originalNames(c, in)
			f := filepath.Join(dir, base)
			switch name {
			case "prior-claim":
				must(t, os.WriteFile(f+".claim", []byte("YOC1"), 0600))
			case "orphan":
				must(t, os.WriteFile(f+".outcome", []byte("previous"), 0600))
			case "seal":
				must(t, os.WriteFile(f+".seal", []byte("prior"), 0600))
			case "symlink":
				must(t, os.Symlink("absent", f+".claim"))
			case "wrong-mode":
				must(t, os.Chmod(dir, 0750))
			}
			for _, query := range []bool{false, true} {
				candidate := &key
				if query {
					candidate = nil
				}
				r, code := originalTransaction(in, c, candidate)
				if code != txOriginalUnknown || len(r.member) != 0 {
					t.Fatal("ambiguous state admitted")
				}
			}
			entries, err := os.ReadDir(dir)
			must(t, err)
			if len(entries) > 1 {
				t.Fatal("unexpected extra file")
			}
		})
	}
}

func TestOriginalOperationFormatAndAllPublicInputs(t *testing.T) {
	for _, s := range []string{"4b7ccc4b-cc4e-4f98-b2a3-1f6103ae25fa", "0123456789abcdef", "A_b-Z", "7", string(bytes.Repeat([]byte("e"), 128))} {
		if !txOriginalID.MatchString(s) {
			t.Fatal("Wallet operation refused")
		}
	}
	for _, s := range []string{"", "\n", "short/../file", "a\x00", "a\nb", string(bytes.Repeat([]byte("e"), 129))} {
		if txOriginalID.MatchString(s) {
			t.Fatal("invalid operation accepted")
		}
	}
	in, _, _ := transactionFixture(t)
	c := profileForOriginal(t, t.TempDir())
	name, binding := originalNames(c, in)
	toggled := func(b []byte) []byte { v := bytes.Clone(b); v[0] ^= 1; return v }
	for _, change := range []func(*txInputs){
		func(x *txInputs) { x.message = toggled(x.message) },
		func(x *txInputs) { x.policy = toggled(x.policy) },
		func(x *txInputs) { x.expected.PKA = toggled(x.expected.PKA) },
		func(x *txInputs) { x.expected.PKB = toggled(x.expected.PKB) },
		func(x *txInputs) { x.expected.NetworkID = toggled(x.expected.NetworkID) },
		func(x *txInputs) { x.expected.NativeChainID++ },
		func(x *txInputs) { x.expected.Owner = "other" },
		func(x *txInputs) { x.expected.KeyVersion = "2" },
		func(x *txInputs) { x.expected.ExecutionHeight = "8" },
	} {
		other := in
		change(&other)
		key, digest := originalNames(c, other)
		if key != name || bytes.Equal(binding, digest) {
			t.Fatal("command rebinding or operation alias")
		}
	}
}

func TestOriginalFailureRecordsRemainFailures(t *testing.T) {
	in, _, _ := transactionFixture(t)
	for _, r := range []originalResult{
		{nil, resultInternal, cleanupUnknown}, {nil, resultSigning, cleanupLogicalComplete},
		{nil, resultOutputValidation, cleanupLogicalComplete}, {nil, resultCleanup, cleanupFailed},
	} {
		dir := t.TempDir()
		must(t, os.Chmod(dir, 0700))
		c := profileForOriginal(t, dir)
		base, claim := originalNames(c, in)
		j := originalJournal{dir: c.fd, device: c.device, inode: c.inode, base: base, claimBytes: claim}
		if j.claim() != resultOK || !j.store(r) {
			t.Fatal("failure record missing")
		}
		out, code := originalTransaction(in, c, nil)
		if code != txOriginalObserved || out.code != r.code || out.cleanup != r.cleanup || len(out.member) != 0 {
			t.Fatal("failure promoted or discarded")
		}
	}
}
