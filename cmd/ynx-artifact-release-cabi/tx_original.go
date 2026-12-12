//go:build darwin || linux

package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"os"
	"regexp"

	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch"
	"golang.org/x/sys/unix"
)

const (
	txOriginalUnknown     resultCode = 11
	txOriginalObserved    resultCode = 12
	txOriginalReviewLimit            = 8 << 20
)

var txOriginalID = regexp.MustCompile("^[A-Za-z0-9_-]{1,128}$")

type originalContext struct {
	fd                int
	device, inode     uint64
	operation, review []byte
}

type originalJournal struct {
	dir           int
	device, inode uint64
	base          string
	claimBytes    []byte
	claimed       bool
}

type originalResult struct {
	member  []byte
	code    resultCode
	cleanup cleanupCode
}

// Keep the predecessor's operation-key domain and file name. An incompatible
// or interrupted older claim still consumes that operation. A new binding
// domain includes the original profile identity and every original input.
func originalNames(c originalContext, in txInputs) (string, []byte) {
	h := sha256.New()
	number := func(n uint64) { h.Write(binary.BigEndian.AppendUint64(nil, n)) }
	field := func(b []byte) { number(uint64(len(b))); h.Write(b) }
	h.Write([]byte("YNX-WALLET-SIGN-OP-DATA/v1"))
	field(c.operation)
	id := h.Sum(nil)
	h.Reset()
	h.Write([]byte("YNX-WALLET-SIGN-CABI/v2"))
	e := in.expected
	for _, b := range [][]byte{c.operation, c.review, []byte(e.Owner), in.message, in.policy,
		[]byte(e.KeyVersion), []byte(e.ExecutionHeight), e.NetworkID, e.PKA, e.PKB} {
		field(b)
	}
	number(e.NativeChainID)
	number(c.device)
	number(c.inode)
	return "op-" + hex.EncodeToString(id), h.Sum(append([]byte("TXC2"), id...))
}

func (j *originalJournal) current() bool {
	var s unix.Stat_t
	return unix.Fstat(j.dir, &s) == nil && uint64(s.Dev) == j.device && uint64(s.Ino) == j.inode &&
		s.Nlink > 0 && uint32(s.Mode) == unix.S_IFDIR|0700 && int(s.Uid) == os.Geteuid() && os.Getuid() == os.Geteuid()
}

func (j *originalJournal) sameFile(fd int, name string, size int64) bool {
	var s, n unix.Stat_t
	return unix.Fstat(fd, &s) == nil && unix.Fstatat(j.dir, name, &n, unix.AT_SYMLINK_NOFOLLOW) == nil &&
		s.Dev == n.Dev && s.Ino == n.Ino && s.Nlink == 1 && n.Nlink == 1 && uint64(s.Dev) == j.device &&
		uint32(s.Mode) == unix.S_IFREG|0600 && s.Mode == n.Mode && int(s.Uid) == os.Geteuid() &&
		s.Uid == n.Uid && n.Size == s.Size && s.Size == size
}

// A partial write remains as a permanent fence, never truncated or removed.
// Do not retry close: the kernel may already have reused the descriptor.
func (j *originalJournal) put(suffix string, b []byte) (ok bool) {
	if !j.current() {
		return false
	}
	name := j.base + suffix
	fd, err := unix.Openat(j.dir, name, unix.O_WRONLY|unix.O_CLOEXEC|unix.O_NOFOLLOW|unix.O_CREAT|unix.O_EXCL, 0600)
	if err != nil {
		return false
	}
	defer func() {
		if unix.Close(fd) != nil {
			ok = false
		}
	}()
	if !j.sameFile(fd, name, 0) {
		return false
	}
	n, err := unix.Write(fd, b)
	return err == nil && n == len(b) && unix.Fsync(fd) == nil && unix.Fsync(j.dir) == nil &&
		j.sameFile(fd, name, int64(len(b))) && j.current()
}

func (j *originalJournal) read(suffix string, limit int) (data []byte) {
	name := j.base + suffix
	fd, err := unix.Openat(j.dir, name, unix.O_RDONLY|unix.O_CLOEXEC|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0)
	if err != nil {
		return nil
	}
	defer func() {
		if unix.Close(fd) != nil {
			data = nil
		}
	}()
	var s unix.Stat_t
	if unix.Fstat(fd, &s) != nil || s.Size <= 0 || s.Size > int64(limit) || !j.sameFile(fd, name, s.Size) {
		return nil
	}
	b := make([]byte, s.Size)
	n, err := unix.Read(fd, b)
	if err != nil || n != len(b) || !j.sameFile(fd, name, s.Size) {
		return nil
	}
	return b
}

func (j *originalJournal) sameClaim() bool {
	return j.current() && bytes.Equal(j.read(".claim", len(j.claimBytes)), j.claimBytes)
}

func (j *originalJournal) claim() resultCode {
	var s unix.Stat_t
	// A leftover outcome or seal without its claim is not fresh work.
	for _, suffix := range []string{".outcome", ".seal"} {
		if unix.Fstatat(j.dir, j.base+suffix, &s, unix.AT_SYMLINK_NOFOLLOW) != unix.ENOENT {
			return txOriginalUnknown
		}
	}
	if !j.put(".claim", j.claimBytes) || !j.sameClaim() {
		return txOriginalUnknown
	}
	j.claimed = true
	return resultOK
}

// Only public signed bytes and the original status/cleanup are ever written.
// A seal is published only AFTER the result and directory sync and file close.
// SHA256 detects damage; ownership/nonrollback must come from the Native host.
func (j *originalJournal) store(r originalResult) bool {
	if !j.claimed || !j.sameClaim() {
		return false
	}
	data := append([]byte("TXR2"), j.claimBytes[4:]...)
	data = binary.BigEndian.AppendUint32(data, uint32(r.code))
	data = binary.BigEndian.AppendUint32(data, uint32(r.cleanup))
	data = append(data, r.member...)
	digest := sha256.Sum256(data)
	return j.put(".outcome", data) && j.sameClaim() && j.put(".seal", digest[:])
}

func (j *originalJournal) lookup(plan txPlan) (originalResult, bool) {
	if !j.sameClaim() {
		return originalResult{}, false
	}
	seal := j.read(".seal", sha256.Size)
	header := len(j.claimBytes)
	data := j.read(".outcome", header+8+txMemberMaximum)
	digest := sha256.Sum256(data)
	if len(data) < header+8 || !bytes.Equal(seal, digest[:]) || string(data[:4]) != "TXR2" ||
		!bytes.Equal(data[4:header], j.claimBytes[4:]) {
		return originalResult{}, false
	}
	r := originalResult{data[header+8:], resultCode(binary.BigEndian.Uint32(data[header:])), cleanupCode(binary.BigEndian.Uint32(data[header+4:]))}
	switch r.code {
	case resultOK:
		if r.cleanup != cleanupLogicalComplete || inspectTransactionMember(plan, r.member) != nil {
			return originalResult{}, false
		}
	case resultSigning, resultOutputValidation:
		if len(r.member) != 0 || r.cleanup != cleanupLogicalComplete {
			return originalResult{}, false
		}
	case resultInternal:
		if len(r.member) != 0 || r.cleanup != cleanupUnknown {
			return originalResult{}, false
		}
	case resultCleanup:
		if len(r.member) != 0 || r.cleanup != cleanupFailed {
			return originalResult{}, false
		}
	default:
		return originalResult{}, false
	}
	return r, j.sameClaim()
}

// Called synchronously inside the producer. Nil key means read-only, with no
// path from a missing result to claim, import, signing or repair.
func originalTransaction(in txInputs, c originalContext, key *ynxbatch.KeyMaterial) (r originalResult, code resultCode) {
	r = originalResult{code: txOriginalUnknown, cleanup: cleanupNotRequired}
	if c.fd < 0 || c.device == 0 || c.inode == 0 || !txOriginalID.Match(c.operation) || len(c.review) == 0 || len(c.review) > txOriginalReviewLimit {
		return r, resultInvalidArgument
	}
	plan, preflight := prepareTransaction(in, txMemberCapacity)
	if preflight != resultOK {
		return r, preflight
	}
	base, claim := originalNames(c, in)
	dir, err := unix.Openat(c.fd, ".", unix.O_DIRECTORY|unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return r, txOriginalUnknown
	}
	j := originalJournal{dir: dir, device: c.device, inode: c.inode, base: base, claimBytes: claim}
	defer func() {
		if unix.Close(dir) != nil {
			clear(r.member)
			r.member = nil
			if code == resultOK || code == txOriginalObserved {
				code = txOriginalUnknown
			}
		}
	}()
	if !j.current() {
		return r, txOriginalUnknown
	}
	if key == nil {
		observed, ok := j.lookup(plan)
		if !ok {
			return r, txOriginalUnknown
		}
		return observed, txOriginalObserved
	}
	r.member, r.code, r.cleanup = signTransactionWithClaim(plan, *key, j.claim)
	if !j.claimed {
		return r, r.code
	}
	if !j.store(r) {
		clear(r.member)
		r.member = nil
		return r, txOriginalUnknown
	}
	observed, ok := j.lookup(plan)
	if !ok || observed.code != r.code || observed.cleanup != r.cleanup || !bytes.Equal(observed.member, r.member) {
		clear(r.member)
		r.member = nil
		return r, txOriginalUnknown
	}
	return r, r.code
}
