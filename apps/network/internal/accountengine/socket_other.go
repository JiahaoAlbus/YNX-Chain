//go:build !darwin && !linux

package accountengine

import "os"

type socketStamp struct{ device, inode uint64 }

func createPair() ([2]int, [2]socketStamp, error) {
	return [2]int{-1, -1}, [2]socketStamp{}, ErrState
}
func inspectSocket(int) (socketStamp, error)       { return socketStamp{}, ErrState }
func rawSocketStamp(int) (socketStamp, error)      { return socketStamp{}, ErrState }
func shutdownSocket(int, socketStamp) error        { return ErrState }
func closeSocket(int, socketStamp, *os.File) error { return ErrState }
func ownedExecutable(os.FileInfo) bool             { return false }

func socketIdentity(*os.File) (socketStamp, error) { return socketStamp{}, ErrState }
func closeEndpoint(*endpoint) error                { return ErrState }
