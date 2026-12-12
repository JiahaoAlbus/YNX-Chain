package accountengine

import "golang.org/x/sys/unix"

func kernelPeer(fd int) (uint32, int32, error) {
	c, e := unix.GetsockoptXucred(fd, unix.SOL_LOCAL, unix.LOCAL_PEERCRED)
	if e != nil {
		return 0, 0, e
	}
	pid, e := unix.GetsockoptInt(fd, unix.SOL_LOCAL, unix.LOCAL_PEERPID)
	if e != nil || pid < 1 {
		return 0, 0, ErrCustody
	}
	return c.Uid, int32(pid), nil
}
