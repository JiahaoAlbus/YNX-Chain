//go:build !darwin && !linux

package current4transport

import "os"

type socketStamp struct{ device, inode uint64 }

func createSocketPair() ([2]int, [2]socketStamp, error) {
	return [2]int{-1, -1}, [2]socketStamp{}, ErrUnsupported
}
func inspectSocket(int) (socketStamp, error)       { return socketStamp{}, ErrUnsupported }
func rawSocketStamp(int) (socketStamp, error)      { return socketStamp{}, ErrUnsupported }
func shutdownSocket(int, socketStamp) error        { return ErrUnsupported }
func closeSocket(int, socketStamp, *os.File) error { return ErrUnsupported }
func ownedExecutable(os.FileInfo) bool             { return false }
