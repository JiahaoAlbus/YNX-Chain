//go:build !darwin && !linux

package accountengine

func kernelPeer(int) (uint32, int32, error) { return 0, 0, ErrState }
