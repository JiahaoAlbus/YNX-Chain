//go:build !unix

package receipt

import (
	"errors"
	"os"
)

func openPinnedPublicFile(string) (*os.File, error) {
	return nil, errors.New("pinned public file capture unavailable on this platform")
}
