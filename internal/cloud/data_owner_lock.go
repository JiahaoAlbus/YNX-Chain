package cloud

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"sort"
	"sync/atomic"
	"syscall"

	"golang.org/x/sys/unix"
)

// cloudDataOwner holds the cooperating Service and recovery owner. Its
// sidecar is outside the replaceable data directory. Old processes that do not
// participate in this lock are not fenced by it.
type cloudDataOwner struct {
	lock     *cloudStateWriterLock
	anchor   *os.File
	data     *os.File
	dir      string
	bound    os.FileInfo
	claimed  atomic.Bool
	readOnly bool
}

// acquireReadOnlyCloudDataOwner joins the same parent flock without creating
// or opening a writable sidecar. It cannot initialize, publish or clear state.
func acquireReadOnlyCloudDataOwner(path string) (*cloudDataOwner, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	abs = filepath.Clean(abs)
	parent, err := filepath.EvalSymlinks(filepath.Dir(abs))
	if err != nil {
		return nil, err
	}
	dir := filepath.Join(parent, filepath.Base(abs))
	fd, err := unix.Open(parent, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0)
	if err != nil {
		return nil, err
	}
	anchor := os.NewFile(uintptr(fd), "cloud-readonly-owner-parent")
	if err = unix.Flock(fd, unix.LOCK_EX|unix.LOCK_NB); err != nil {
		_ = anchor.Close()
		if errors.Is(err, unix.EWOULDBLOCK) || errors.Is(err, unix.EAGAIN) {
			return nil, errCloudStateWriterBusy
		}
		return nil, err
	}
	owner := &cloudDataOwner{anchor: anchor, dir: dir, readOnly: true}
	if err = owner.verifyAnchor(); err != nil {
		_ = owner.Close()
		return nil, err
	}
	info, err := os.Lstat(dir)
	if err != nil {
		_ = owner.Close()
		return nil, err
	}
	if err = owner.bindInfo(info); err != nil {
		_ = owner.Close()
		return nil, err
	}
	return owner, nil
}

func (o *cloudDataOwner) claim() error {
	if o == nil || o.readOnly {
		return ErrInvalid
	}
	if !o.claimed.CompareAndSwap(false, true) {
		return errCloudStateWriterBusy
	}
	if err := o.verify(); err != nil {
		o.claimed.Store(false)
		return err
	}
	return nil
}

func acquireCloudDataOwner(path string) (*cloudDataOwner, error) {
	return acquireCloudDataOwnerWithAnchor(path, nil)
}

func acquireCloudDataOwnerWithAnchor(path string, shared *os.File) (*cloudDataOwner, error) {
	path, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	path = filepath.Clean(path)
	parent, err := filepath.EvalSymlinks(filepath.Dir(path))
	if err != nil {
		return nil, err
	}
	base := filepath.Base(path)
	if base == "." || base == string(filepath.Separator) {
		return nil, ErrInvalid
	}
	dir := filepath.Join(parent, base)
	// Hold the parent inode as well: removing or replacing the sidecar alone
	// cannot let another participating owner acquire a different lock inode.
	var fd int
	if shared == nil {
		fd, err = unix.Open(parent, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0)
	} else {
		fd, err = unix.Dup(int(shared.Fd()))
		if err == nil {
			unix.CloseOnExec(fd)
		}
	}
	if err != nil {
		return nil, err
	}
	anchor := os.NewFile(uintptr(fd), "cloud-data-owner-parent")
	if shared == nil {
		if err = unix.Flock(fd, unix.LOCK_EX|unix.LOCK_NB); err != nil {
			_ = anchor.Close()
			if errors.Is(err, unix.EWOULDBLOCK) || errors.Is(err, unix.EAGAIN) {
				return nil, errCloudStateWriterBusy
			}
			return nil, err
		}
	}
	// The stable name is not inside the directory restore replaces.
	lock, err := acquireCloudStateWriterLock(filepath.Join(parent, "."+base+".ynx-cloud-owner"))
	if err != nil {
		_ = anchor.Close()
		return nil, err
	}
	owner := &cloudDataOwner{lock: lock, anchor: anchor, dir: dir}
	if err = owner.verifyAnchor(); err != nil {
		_ = owner.Close()
		return nil, err
	}
	info, err := os.Lstat(dir)
	if errors.Is(err, os.ErrNotExist) {
		return owner, nil
	}
	if err != nil {
		_ = owner.Close()
		return nil, err
	}
	if err = owner.bindInfo(info); err != nil {
		_ = owner.Close()
		return nil, err
	}
	return owner, nil
}

// acquireCloudDataOwnerSet takes nonblocking locks in a stable order and
// duplicates a single locked parent description for paths with the same
// physical parent. A failed acquisition closes every partial owner.
func acquireCloudDataOwnerSet(paths ...string) ([]*cloudDataOwner, error) {
	if len(paths) == 0 {
		return nil, ErrInvalid
	}
	ordered := append([]string(nil), paths...)
	sort.Strings(ordered)
	owners := make([]*cloudDataOwner, 0, len(ordered))
	fail := func(err error) ([]*cloudDataOwner, error) {
		for i := len(owners) - 1; i >= 0; i-- {
			_ = owners[i].Close()
		}
		return nil, err
	}
	for _, path := range ordered {
		abs, err := filepath.Abs(path)
		if err != nil {
			return fail(err)
		}
		parent, err := filepath.EvalSymlinks(filepath.Dir(filepath.Clean(abs)))
		if err != nil {
			return fail(err)
		}
		parentInfo, err := os.Stat(parent)
		if err != nil {
			return fail(err)
		}
		dir := filepath.Join(parent, filepath.Base(abs))
		var shared *os.File
		duplicate := false
		for _, owner := range owners {
			if owner.dir == dir {
				duplicate = true
				break
			}
			held, statErr := owner.anchor.Stat()
			if statErr != nil {
				return fail(statErr)
			}
			if os.SameFile(held, parentInfo) {
				shared = owner.anchor
			}
		}
		if duplicate {
			continue
		}
		owner, err := acquireCloudDataOwnerWithAnchor(dir, shared)
		if err != nil {
			return fail(err)
		}
		owners = append(owners, owner)
	}
	return owners, nil
}

func (o *cloudDataOwner) verifyAnchor() error {
	if o == nil || o.anchor == nil {
		return ErrInvalid
	}
	held, err := o.anchor.Stat()
	if err != nil {
		return err
	}
	named, err := os.Lstat(filepath.Dir(o.dir))
	if err != nil {
		return err
	}
	if !held.IsDir() || !named.IsDir() || !os.SameFile(held, named) {
		return ErrInvalid
	}
	return nil
}

func (o *cloudDataOwner) bindInfo(info os.FileInfo) error {
	if o == nil || info == nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return ErrInvalid
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || stat.Uid != uint32(os.Getuid()) {
		return ErrInvalid
	}
	if o.bound != nil && !os.SameFile(o.bound, info) {
		return ErrInvalid
	}
	if o.data == nil {
		fd, err := unix.Openat(int(o.anchor.Fd()), filepath.Base(o.dir), unix.O_RDONLY|unix.O_DIRECTORY|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0)
		if err != nil {
			return err
		}
		data := os.NewFile(uintptr(fd), "cloud-original-data-directory")
		pinned, err := data.Stat()
		if err != nil || !os.SameFile(info, pinned) {
			_ = data.Close()
			return errors.Join(ErrInvalid, err)
		}
		o.data = data
	}
	o.bound = info
	return nil
}

func (o *cloudDataOwner) bind() error {
	if o == nil || o.lock == nil {
		return ErrInvalid
	}
	if err := o.verifyAnchor(); err != nil {
		return err
	}
	if err := o.lock.verify(); err != nil {
		return err
	}
	info, err := os.Lstat(o.dir)
	if err != nil {
		return err
	}
	return o.bindInfo(info)
}

func (o *cloudDataOwner) verify() error {
	if o == nil || (o.lock == nil && !o.readOnly) || o.bound == nil {
		return ErrInvalid
	}
	if err := o.verifyAnchor(); err != nil {
		return err
	}
	if !o.readOnly {
		if err := o.lock.verify(); err != nil {
			return err
		}
	}
	info, err := os.Lstat(o.dir)
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 || !os.SameFile(o.bound, info) {
		return ErrInvalid
	}
	return nil
}

// openOriginalRead addresses the bound data inode via its held descriptor.
// It is a candidate for snapshot reads; production paths are not wired yet.
func (o *cloudDataOwner) openOriginalRead(name string) (*os.File, error) {
	if name == "" || name == "." || name == ".." || filepath.Base(name) != name {
		return nil, ErrInvalid
	}
	if err := o.verify(); err != nil {
		return nil, err
	}
	fd, err := unix.Openat(int(o.data.Fd()), name, unix.O_RDONLY|unix.O_CLOEXEC|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	f := os.NewFile(uintptr(fd), "cloud-original-state-read")
	info, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, err
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || !info.Mode().IsRegular() || stat.Nlink != 1 || stat.Uid != uint32(os.Getuid()) {
		_ = f.Close()
		return nil, ErrInvalid
	}
	return f, nil
}

// replaceOriginalFile creates and renames a snapshot relative to the held
// data directory, so a path replacement cannot redirect the write. Once rename
// succeeds, any sync or identity failure is an unknown commit, never a retry.
// This is not a complete transaction without the original journal fence.
func (o *cloudDataOwner) replaceOriginalFile(name string, body []byte, syncAfterRename func() error) error {
	if o == nil || o.readOnly {
		return ErrInvalid
	}
	if name == "" || name == "." || name == ".." || filepath.Base(name) != name {
		return ErrInvalid
	}
	if err := o.verify(); err != nil {
		return err
	}
	if err := o.checkOriginalTarget(name); err != nil {
		return err
	}
	temp := ".cloud-state-" + newID("tmp")
	fd, err := unix.Openat(int(o.data.Fd()), temp, unix.O_WRONLY|unix.O_CREAT|unix.O_EXCL|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0600)
	if err != nil {
		return err
	}
	f := os.NewFile(uintptr(fd), "cloud-original-snapshot")
	defer unix.Unlinkat(int(o.data.Fd()), temp, 0)
	n, err := f.Write(body)
	if err == nil && n != len(body) {
		err = io.ErrShortWrite
	}
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil || closeErr != nil {
		return errors.Join(err, closeErr)
	}
	if err = o.verify(); err != nil {
		return err
	}
	if err = o.checkOriginalTarget(name); err != nil {
		return err
	}
	if err = unix.Renameat(int(o.data.Fd()), temp, int(o.data.Fd()), name); err != nil {
		return err
	}
	if err = o.data.Sync(); err != nil {
		return errors.Join(errObjectCommitUnknown, err)
	}
	if syncAfterRename != nil {
		if err = syncAfterRename(); err != nil {
			return errors.Join(errObjectCommitUnknown, err)
		}
	}
	if err = o.verify(); err != nil {
		return errors.Join(errObjectCommitUnknown, err)
	}
	return nil
}

func (o *cloudDataOwner) checkOriginalTarget(name string) error {
	var st unix.Stat_t
	err := unix.Fstatat(int(o.data.Fd()), name, &st, unix.AT_SYMLINK_NOFOLLOW)
	if errors.Is(err, unix.ENOENT) {
		return nil
	}
	if err != nil {
		return err
	}
	if st.Mode&unix.S_IFMT != unix.S_IFREG || st.Nlink != 1 || st.Uid != uint32(os.Getuid()) {
		return ErrInvalid
	}
	return nil
}

func (o *cloudDataOwner) Close() error {
	if o == nil || (o.lock == nil && !o.readOnly) {
		return ErrInvalid
	}
	var err error
	if o.data != nil {
		err = o.data.Close()
		o.data = nil
	}
	if o.lock != nil {
		err = errors.Join(err, o.lock.Close())
		o.lock = nil
	}
	if o.anchor != nil {
		err = errors.Join(err, o.anchor.Close())
		o.anchor = nil
	}
	o.readOnly = false
	return err
}
