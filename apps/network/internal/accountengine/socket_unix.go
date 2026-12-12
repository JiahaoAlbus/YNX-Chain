//go:build darwin || linux

package accountengine

import (
	"errors"
	"os"
	"syscall"

	"golang.org/x/sys/unix"
)

type socketStamp struct{ device, inode uint64 }

func createPair() ([2]int, [2]socketStamp, error) {
	var stamps [2]socketStamp
	// Close-on-exec before releasing Go's fork lock, including platforms without
	// atomic SOCK_CLOEXEC. ExtraFiles intentionally inherits only the chosen end.
	syscall.ForkLock.Lock()
	fds, err := unix.Socketpair(unix.AF_UNIX, unix.SOCK_STREAM, 0)
	created := err == nil
	if err == nil {
		for _, fd := range fds {
			if _, e := unix.FcntlInt(uintptr(fd), unix.F_SETFD, unix.FD_CLOEXEC); e != nil {
				err = e
				break
			}
		}
	}
	syscall.ForkLock.Unlock()
	if err != nil {
		// Failed x/sys named returns may be [0,0]. Only an actually created pair
		// grants closing authority; never close caller stdin on creation failure.
		if created {
			for _, fd := range fds {
				_ = unix.Close(fd)
			}
		}
		return [2]int{-1, -1}, stamps, err
	}
	for i, fd := range fds {
		stamp, e := inspectSocket(fd)
		if e != nil {
			_ = unix.Close(fds[0])
			_ = unix.Close(fds[1])
			return [2]int{-1, -1}, stamps, e
		}
		stamps[i] = stamp
		if _, e = unix.Getpeername(fd); e != nil {
			_ = unix.Close(fds[0])
			_ = unix.Close(fds[1])
			return [2]int{-1, -1}, stamps, e
		}
	}
	if stamps[0].inode == 0 || stamps[1].inode == 0 || stamps[0] == stamps[1] {
		_ = unix.Close(fds[0])
		_ = unix.Close(fds[1])
		return [2]int{-1, -1}, stamps, ErrState
	}
	return fds, stamps, nil
}
func rawSocketStamp(fd int) (socketStamp, error) {
	var stat unix.Stat_t
	if fd < 0 || unix.Fstat(fd, &stat) != nil || stat.Mode&unix.S_IFMT != unix.S_IFSOCK {
		return socketStamp{}, ErrCustody
	}
	return socketStamp{uint64(stat.Dev), uint64(stat.Ino)}, nil
}
func inspectSocket(fd int) (socketStamp, error) {
	var stat unix.Stat_t
	if fd < 0 || unix.Fstat(fd, &stat) != nil || stat.Mode&unix.S_IFMT != unix.S_IFSOCK {
		return socketStamp{}, ErrCustody
	}
	local, e := unix.Getsockname(fd)
	if e != nil {
		return socketStamp{}, ErrCustody
	}
	if _, ok := local.(*unix.SockaddrUnix); !ok {
		return socketStamp{}, ErrCustody
	}
	// A known shutdown socket may report ENOTCONN. Identity/type/CLOEXEC remain
	// sufficient for closing OUR original socket, without re-adopting a peer.
	kind, e := unix.GetsockoptInt(fd, unix.SOL_SOCKET, unix.SO_TYPE)
	if e != nil || kind != unix.SOCK_STREAM {
		return socketStamp{}, ErrCustody
	}
	flags, e := unix.FcntlInt(uintptr(fd), unix.F_GETFD, 0)
	if e != nil || flags&unix.FD_CLOEXEC == 0 {
		return socketStamp{}, ErrCustody
	}
	return socketStamp{uint64(stat.Dev), uint64(stat.Ino)}, nil
}
func shutdownSocket(fd int, stamp socketStamp) error {
	now, err := inspectSocket(fd)
	if err != nil || now != stamp {
		return ErrCustody
	}
	err = unix.Shutdown(fd, unix.SHUT_RDWR)
	if errors.Is(err, unix.ENOTCONN) {
		return nil
	}
	return err
}
func closeSocket(fd int, stamp socketStamp, file *os.File) error {
	now, err := inspectSocket(fd)
	if err != nil || now != stamp {
		return ErrCustody
	}
	if file != nil {
		return file.Close()
	}
	return unix.Close(fd)
}
func ownedExecutable(info os.FileInfo) bool {
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && (stat.Uid == uint32(os.Geteuid()) || stat.Uid == 0)
}

func socketIdentity(file *os.File) (socketStamp, error) {
	if file == nil {
		return socketStamp{}, ErrCustody
	}
	return rawSocketStamp(int(file.Fd()))
}
func closeEndpoint(e *endpoint) error {
	if e.closed {
		return nil
	}
	if err := shutdownSocket(e.fd, e.stamp); err != nil {
		return err
	}
	if err := closeSocket(e.fd, e.stamp, e.file); err != nil {
		return err
	}
	e.closed = true
	e.fd = -1
	return nil
}
