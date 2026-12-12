//go:build darwin

package current4transport

import "golang.org/x/sys/unix"

func brokerKernelPeer(fd int) (uint32, int32, error) {
	u, e := unix.GetsockoptXucred(fd, unix.SOL_LOCAL, unix.LOCAL_PEERCRED)
	if e != nil {
		return 0, 0, e
	}
	p, e := unix.GetsockoptInt(fd, unix.SOL_LOCAL, unix.LOCAL_PEERPID)
	return u.Uid, int32(p), e
}
