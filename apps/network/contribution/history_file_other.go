//go:build !unix

package contribution

import "os"

func readHistorySnapshot(string, os.FileInfo) ([]byte, error) {
	return nil, ErrHistoryUnavailable
}
