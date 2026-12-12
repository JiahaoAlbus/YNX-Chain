//go:build linux || darwin

package kernel

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"math"
	"os"
	"path/filepath"
	"sync"
	"syscall"
	"time"
)

const socialLoginFile = "social-login-transactions.sealed"
const socialLoginMagic = "YNX-SOCIAL-LOGIN-TRANSACTIONS-V1\n"

// This store is server-only sealed custody. Key loading is explicit; it never
// creates a seal/signing key, falls back to memory, or uses a public journal.
type SocialLoginTransactions struct {
	mu                sync.Mutex
	file              *os.File
	directory, parent *os.File
	directoryPath     string
	seal              cipher.AEAD
	header            [len(socialLoginMagic) + 32]byte
	records           map[string]socialLoginRecord
	events            uint64
	size              int64
	lastNow           int64
	now               func() time.Time
	poisoned, closed  bool
	primary, closeErr error
	appendBytes       func([]byte) (int, error)
	syncFile          func() error
	closeFile         func() error
	profile           socialLoginProfile
	sealPath          string
	m1qa              *socialM1QAProfileOwner
	registration      string
	priorStarts       []qaLoginReservation
}

func socialLoginSeal(keyFile string) (cipher.AEAD, error) {
	if !filepath.IsAbs(keyFile) {
		return nil, ErrSocialLoginUnavailable
	}
	fd, err := syscall.Open(keyFile, syscall.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0)
	if err != nil {
		return nil, ErrSocialLoginUnavailable
	}
	f := os.NewFile(uintptr(fd), "social-login-seal-key")
	good := func(st os.FileInfo) bool {
		v, ok := st.Sys().(*syscall.Stat_t)
		return ok && st.Mode().IsRegular() && st.Mode().Perm()&0077 == 0 && st.Size() == 32 && v.Nlink == 1 && v.Uid == uint32(os.Geteuid())
	}
	st, err := f.Stat()
	if err != nil || !good(st) {
		_ = f.Close()
		return nil, ErrSocialLoginUnavailable
	}
	pathStat, err := os.Lstat(keyFile)
	if err != nil || !good(pathStat) || !os.SameFile(st, pathStat) {
		_ = f.Close()
		return nil, ErrSocialLoginUnavailable
	}
	var key [32]byte
	defer func() {
		for i := range key {
			key[i] = 0
		}
	}()
	_, readErr := io.ReadFull(f, key[:])
	var extra [1]byte
	_, tailErr := f.Read(extra[:])
	closeErr := f.Close()
	if readErr != nil || tailErr != io.EOF || closeErr != nil {
		return nil, ErrSocialLoginUnavailable
	}
	block, err := aes.NewCipher(key[:])
	if err != nil {
		return nil, ErrSocialLoginUnavailable
	}
	seal, err := cipher.NewGCM(block)
	if err != nil {
		return nil, ErrSocialLoginUnavailable
	}
	return seal, nil
}
func socialLoginPrivateDir(path string) error {
	st, err := os.Lstat(path)
	if err != nil || !socialLoginOwned(st, true) {
		return ErrSocialLoginUnavailable
	}
	return nil
}
func socialLoginSyncDir(path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	return errors.Join(f.Sync(), f.Close())
}

func provisionSocialLoginTransactionsForProfile(directory, keyFile string, profile socialLoginProfile) error {
	if !filepath.IsAbs(directory) || filepath.Dir(directory) == directory {
		return ErrSocialLoginUnavailable
	}
	seal, err := socialLoginSeal(keyFile)
	if err != nil {
		return err
	}
	if err := socialLoginPrivateDir(filepath.Dir(directory)); err != nil {
		return err
	}
	var header [len(socialLoginMagic) + 32]byte
	copy(header[:], profile.magic())
	if _, err := io.ReadFull(rand.Reader, header[len(socialLoginMagic):]); err != nil {
		return ErrSocialLoginUnavailable
	}
	nonce := make([]byte, seal.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return ErrSocialLoginUnavailable
	}
	sealedHeader := append(bytes.Clone(header[:]), nonce...)
	sealedHeader = append(sealedHeader, seal.Seal(nil, nonce, nil, header[:])...)
	if err := os.Mkdir(directory, 0700); err != nil {
		return ErrSocialLoginUnavailable
	}
	fd, err := syscall.Open(filepath.Join(directory, profile.file()), syscall.O_WRONLY|syscall.O_CREAT|syscall.O_EXCL|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0600)
	if err != nil {
		return errors.Join(ErrSocialLoginUnknown, err)
	}
	f := os.NewFile(uintptr(fd), profile.file())
	if err := syscall.Flock(fd, syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return errors.Join(ErrSocialLoginUnknown, err, f.Close())
	}
	n, writeErr := f.Write(sealedHeader)
	if n != len(sealedHeader) && writeErr == nil {
		writeErr = io.ErrShortWrite
	}
	var syncErr error
	if writeErr == nil {
		syncErr = f.Sync()
	}
	if err := errors.Join(writeErr, syncErr, f.Close()); err != nil {
		return errors.Join(ErrSocialLoginUnknown, err)
	}
	if err := errors.Join(socialLoginSyncDir(directory), socialLoginSyncDir(filepath.Dir(directory))); err != nil {
		return errors.Join(ErrSocialLoginUnknown, err)
	}
	return nil
}
func openSocialLoginTransactionsBoundProfile(directory, keyFile string, profile socialLoginProfile, registration string) (*SocialLoginTransactions, error) {
	return openLoginJournal(directory, keyFile, profile, registration, "")
}

func openLoginJournal(directory, keyFile string, profile socialLoginProfile, registration, pair string) (*SocialLoginTransactions, error) {
	previous, err := qaLoginPredecessor(pair, registration)
	if err != nil || (previous != "" && profile != socialLoginM1QA) {
		return nil, ErrSocialLoginBinding
	}
	var prefix *SocialLoginTransactions
	if previous != "" {
		prefix = &SocialLoginTransactions{profile: profile, registration: previous, records: make(map[string]socialLoginRecord)}
		defer func() {
			for id, r := range prefix.records {
				clear(r.Family)
				delete(prefix.records, id)
			}
		}()
	}
	if !filepath.IsAbs(directory) {
		return nil, ErrSocialLoginUnavailable
	}
	if err := socialLoginPrivateDir(directory); err != nil {
		return nil, err
	}
	seal, err := socialLoginSeal(keyFile)
	if err != nil {
		return nil, err
	}
	dir, err := socialLoginOpenDirectory(directory)
	if err != nil {
		return nil, err
	}
	parent, err := socialLoginOpenDirectory(filepath.Dir(directory))
	if err != nil {
		_ = dir.Close()
		return nil, err
	}
	fd, err := syscall.Open(filepath.Join(directory, profile.file()), syscall.O_RDWR|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0600)
	if err != nil {
		_ = dir.Close()
		_ = parent.Close()
		return nil, ErrSocialLoginUnavailable
	}
	f := os.NewFile(uintptr(fd), profile.file())
	fail := func(cause error) (*SocialLoginTransactions, error) {
		return nil, errors.Join(cause, f.Close(), dir.Close(), parent.Close())
	}
	if err := syscall.Flock(fd, syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return fail(ErrSocialLoginUnavailable)
	}
	stat, err := f.Stat()
	if err != nil || !socialLoginOwned(stat, false) || stat.Size() > socialLoginMaxFile {
		return fail(ErrSocialLoginCorrupt)
	}
	s := &SocialLoginTransactions{directory: dir, parent: parent, directoryPath: directory, file: f, seal: seal, records: make(map[string]socialLoginRecord), now: time.Now, appendBytes: f.Write, syncFile: f.Sync, closeFile: f.Close, size: stat.Size(), profile: profile, sealPath: keyFile, registration: registration}
	if err := s.checkPaths(); err != nil {
		return fail(err)
	}
	if _, err := io.ReadFull(f, s.header[:]); err != nil || !bytes.Equal(s.header[:len(socialLoginMagic)], []byte(profile.magic())) {
		return fail(ErrSocialLoginCorrupt)
	}
	headerSeal := make([]byte, seal.NonceSize()+seal.Overhead())
	if _, err := io.ReadFull(f, headerSeal); err != nil {
		return fail(ErrSocialLoginCorrupt)
	}
	if _, err := seal.Open(nil, headerSeal[:seal.NonceSize()], headerSeal[seal.NonceSize():], s.header[:]); err != nil {
		return fail(ErrSocialLoginCorrupt)
	}
	consumed := int64(len(s.header) + len(headerSeal))
	var frame [socialLoginMaxRecord + 64]byte
	for {
		var length [4]byte
		n, err := io.ReadFull(f, length[:])
		if n == 0 && err == io.EOF {
			break
		}
		if err != nil {
			return fail(ErrSocialLoginCorrupt)
		}
		size := int(binary.BigEndian.Uint32(length[:]))
		if size <= seal.NonceSize()+seal.Overhead() || size > len(frame) || s.events >= socialLoginMaxEvents {
			return fail(ErrSocialLoginCorrupt)
		}
		if _, err := io.ReadFull(f, frame[:size]); err != nil {
			return fail(ErrSocialLoginCorrupt)
		}
		consumed += int64(4 + size)
		if consumed > socialLoginMaxFile {
			return fail(ErrSocialLoginCorrupt)
		}

		// Explicit fresh provisioning only. Main must never call this on Open failure.
		// Existing paths are refused, including partial/corrupt prior attempts.
		plain, err := seal.Open(nil, frame[:seal.NonceSize()], frame[seal.NonceSize():size], s.aad(s.events+1))
		if err != nil {
			return fail(ErrSocialLoginCorrupt)
		}
		var r socialLoginRecord
		d := json.NewDecoder(bytes.NewReader(plain))
		d.DisallowUnknownFields()
		decodeErr := d.Decode(&r)
		trailingErr := d.Decode(new(any))
		canonical, _ := json.Marshal(r)
		valid := decodeErr == nil && trailingErr == io.EOF && bytes.Equal(plain, canonical)
		archived := r.ProfileBinding != s.registration
		if archived {
			valid = valid && s.validateQAPrefixRecord(prefix, r)
		} else {
			valid = valid && s.validNext(r)
		}
		for i := range plain {
			plain[i] = 0
		}
		for i := range canonical {
			canonical[i] = 0
		}
		if !valid {
			return fail(ErrSocialLoginCorrupt)
		}
		if !archived {
			s.records[r.ID] = r
		}
		s.events++
		if r.Observed > s.lastNow {
			s.lastNow = r.Observed
		}
	}
	after, err := f.Stat()
	if err != nil || consumed != stat.Size() || after.Size() != consumed {
		return fail(ErrSocialLoginCorrupt)
	}
	if _, err := f.Seek(0, io.SeekEnd); err != nil {
		return fail(ErrSocialLoginUnavailable)
	}
	if err := errors.Join(f.Sync(), dir.Sync(), parent.Sync()); err != nil {
		return fail(errors.Join(ErrSocialLoginUnknown, err))
	}
	if err := s.checkPaths(); err != nil {
		return fail(err)
	}
	return s, nil
}
func (s *SocialLoginTransactions) aad(sequence uint64) []byte {
	b := make([]byte, len(s.header)+8)
	copy(b, s.header[:])
	binary.BigEndian.PutUint64(b[len(s.header):], sequence)
	return b
}
func (s *SocialLoginTransactions) current(ctx context.Context) (int64, error) {
	if s.poisoned {
		return 0, s.primary
	}
	if s.closed {
		return 0, ErrSocialLoginUnavailable
	}
	if err := s.checkPaths(); err != nil {
		return 0, s.latch(err)
	}
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	now := s.now().UnixMilli()
	if now <= 0 || now < s.lastNow || now > math.MaxInt64-socialLoginLifetime.Milliseconds() {
		return 0, ErrSocialLoginInvalid
	}
	s.lastNow = now
	return now, nil
}

func socialLoginPhaseValid(r socialLoginRecord) bool {
	if len(r.Family) > 8192 {
		return false
	}
	switch r.Phase {
	case SocialLoginAwaitCallback:
		return r.Code == "" && r.CallbackError == "" && len(r.Family) == 0
	case SocialLoginCodeBound, SocialLoginRedemptionPending:
		return socialLoginToken(r.Code) && r.CallbackError == "" && len(r.Family) == 0
	case SocialLoginCallbackDenied:
		return r.Code == "" && (r.CallbackError == "access_denied" || r.CallbackError == "login_required") && len(r.Family) == 0
	case SocialLoginFamilyCaptured:
		return socialLoginToken(r.Code) && r.CallbackError == "" && socialLoginFamilyShape(r.Family)
	case SocialLoginCancelled:
		if r.Code != "" && !socialLoginToken(r.Code) {
			return false
		}
		if r.CallbackError != "" && (r.CallbackError != "access_denied" && r.CallbackError != "login_required" || r.Code != "") {
			return false
		}
		return len(r.Family) == 0 || socialLoginToken(r.Code) && socialLoginFamilyShape(r.Family)
	}
	return false
}
func (s *SocialLoginTransactions) validNext(r socialLoginRecord) bool {
	if r.ProfileBinding != s.registration || s.reservedLogin(r.ID, r.OriginalStartKeyHash) {
		return false
	}
	if r.OriginalStartKeyHash != "" {
		hash, err := hex.DecodeString(r.OriginalStartKeyHash)
		if err != nil || len(hash) != 32 || hex.EncodeToString(hash) != r.OriginalStartKeyHash || r.BrowserBinding == "" {
			return false
		}
		for id, old := range s.records {
			if id != r.ID && old.OriginalStartKeyHash == r.OriginalStartKeyHash {
				return false
			}
		}
	}

	if !socialLoginToken(r.ID) || !socialLoginToken(r.State) || !socialLoginToken(r.Verifier) || !socialLoginToken(r.RequestID) || !socialLoginIntentValid(r.Intent) || r.Created <= 0 || r.Created > math.MaxInt64-socialLoginLifetime.Milliseconds() || r.Deadline-r.Created != socialLoginLifetime.Milliseconds() || r.Observed < r.Created || r.Observed < s.lastNow || !socialLoginPhaseValid(r) {
		return false
	}
	if r.BrowserBinding != "" && (!socialLoginToken(r.BrowserBinding) || socialLoginHash(r.BrowserBinding) != r.BrowserHash) {
		return false
	}
	h, err := hex.DecodeString(r.BrowserHash)
	if err != nil || len(h) != 32 || hex.EncodeToString(h) != r.BrowserHash {
		return false
	}
	old, exists := s.records[r.ID]
	if !exists {
		return len(s.records)+len(s.priorStarts) < socialLoginMaxTransactions && r.Version == 1 && r.Phase == SocialLoginAwaitCallback
	}
	if r.Version != old.Version+1 || r.OriginalStartKeyHash != old.OriginalStartKeyHash || r.State != old.State || r.Verifier != old.Verifier || r.RequestID != old.RequestID || r.BrowserBinding != old.BrowserBinding || r.BrowserHash != old.BrowserHash || r.Intent != old.Intent || r.Created != old.Created || r.Deadline != old.Deadline {
		return false
	}
	if old.Phase != SocialLoginAwaitCallback && (r.Code != old.Code || r.CallbackError != old.CallbackError) || len(old.Family) > 0 && !bytes.Equal(old.Family, r.Family) {
		return false
	}
	if old.Phase == SocialLoginCancelled {
		return false
	}
	if r.Phase == SocialLoginCancelled {
		return true
	}
	return old.Phase == SocialLoginAwaitCallback && (r.Phase == SocialLoginCodeBound || r.Phase == SocialLoginCallbackDenied) || old.Phase == SocialLoginCodeBound && r.Phase == SocialLoginRedemptionPending || old.Phase == SocialLoginRedemptionPending && r.Phase == SocialLoginFamilyCaptured
}
func (s *SocialLoginTransactions) persist(ctx context.Context, r socialLoginRecord) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if !s.validNext(r) {
		return ErrSocialLoginInvalid
	}
	plain, err := json.Marshal(r)
	if err != nil || len(plain) > socialLoginMaxRecord {
		return ErrSocialLoginInvalid
	}
	defer func() {
		for i := range plain {
			plain[i] = 0
		}
	}()
	nonce := make([]byte, s.seal.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return ErrSocialLoginUnavailable
	}
	encrypted := s.seal.Seal(nil, nonce, plain, s.aad(s.events+1))
	size := len(nonce) + len(encrypted)
	if s.events >= socialLoginMaxEvents || int64(4+size) > socialLoginMaxFile-s.size {
		return ErrSocialLoginUnavailable
	}
	frame := make([]byte, 4+size)
	binary.BigEndian.PutUint32(frame[:4], uint32(size))
	copy(frame[4:], nonce)
	copy(frame[4+len(nonce):], encrypted)
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := s.checkPaths(); err != nil {
		return s.latch(err)
	}
	n, writeErr := s.appendBytes(frame)
	if n != len(frame) && writeErr == nil {
		writeErr = io.ErrShortWrite
	}
	if writeErr != nil {
		return s.latch(writeErr)
	}
	if err := s.syncFile(); err != nil {
		return s.latch(err)
	}
	if err := s.checkPaths(); err != nil {
		return s.latch(err)
	}
	r.Family = bytes.Clone(r.Family)
	s.records[r.ID] = r
	s.events++
	s.size += int64(len(frame))
	if err := ctx.Err(); err != nil {
		return s.latch(err)
	}
	return nil
}
func (s *SocialLoginTransactions) latch(cause error) error {
	if s.poisoned {
		return s.primary
	}
	s.poisoned = true
	s.primary = errors.Join(ErrSocialLoginUnknown, cause)
	return s.primary
}
func (s *SocialLoginTransactions) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return s.closeErr
	}
	s.closed = true
	s.closeErr = s.primary
	if err := errors.Join(s.closeFile(), s.directory.Close(), s.parent.Close()); err != nil {
		s.closeErr = errors.Join(s.closeErr, ErrSocialLoginUnknown, err)
		s.poisoned = true
		s.primary = s.closeErr
	}
	return s.closeErr
}

// Point-in-time custody checks, not hostile same-UID ABA prevention.
func socialLoginOwned(st os.FileInfo, directory bool) bool {
	if st == nil {
		return false
	}
	v, ok := st.Sys().(*syscall.Stat_t)
	if !ok || v.Uid != uint32(os.Geteuid()) || st.Mode().Perm()&0077 != 0 {
		return false
	}
	if directory {
		return st.IsDir() && st.Mode()&os.ModeSymlink == 0
	}
	return st.Mode().IsRegular() && v.Nlink == 1
}
func socialLoginOpenDirectory(path string) (*os.File, error) {
	fd, err := syscall.Open(path, syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0)
	if err != nil {
		return nil, ErrSocialLoginUnavailable
	}
	f := os.NewFile(uintptr(fd), "social-login-directory")
	st, err := f.Stat()
	named, nameErr := os.Lstat(path)
	if err != nil || nameErr != nil || !socialLoginOwned(st, true) || !socialLoginOwned(named, true) || !os.SameFile(st, named) {
		_ = f.Close()
		return nil, ErrSocialLoginUnavailable
	}
	return f, nil
}
func (s *SocialLoginTransactions) checkPaths() error {
	for _, item := range []struct {
		f    *os.File
		path string
		dir  bool
	}{
		{s.parent, filepath.Dir(s.directoryPath), true},
		{s.directory, s.directoryPath, true},
		{s.file, filepath.Join(s.directoryPath, s.profile.file()), false},
	} {
		held, err := item.f.Stat()
		named, nameErr := os.Lstat(item.path)
		if err != nil || nameErr != nil || !socialLoginOwned(held, item.dir) || !socialLoginOwned(named, item.dir) || !os.SameFile(held, named) {
			return ErrSocialLoginUnavailable
		}
	}
	return nil
}

func ProvisionSocialLoginTransactions(directory, keyFile string) error {
	return provisionSocialLoginTransactionsForProfile(directory, keyFile, socialLoginProduction)
}
func OpenSocialLoginTransactions(directory, keyFile string) (*SocialLoginTransactions, error) {
	return openSocialLoginTransactionsForProfile(directory, keyFile, socialLoginProduction)
}
func openSocialLoginTransactionsForProfile(directory, keyFile string, profile socialLoginProfile) (*SocialLoginTransactions, error) {
	return openSocialLoginTransactionsBoundProfile(directory, keyFile, profile, "")
}
