//go:build linux

package current4transport

import "golang.org/x/sys/unix"

func brokerKernelPeer(fd int) (uint32, int32, error) {
	u, e := unix.GetsockoptUcred(fd, unix.SOL_SOCKET, unix.SO_PEERCRED)
	if e != nil {
		return 0, 0, e
	}
	return u.Uid, u.Pid, nil
}
