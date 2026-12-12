package accountengine

import "golang.org/x/sys/unix"

func kernelPeer(fd int) (uint32, int32, error) {
	c, e := unix.GetsockoptUcred(fd, unix.SOL_SOCKET, unix.SO_PEERCRED)
	if e != nil {
		return 0, 0, e
	}
	return c.Uid, c.Pid, nil
}
