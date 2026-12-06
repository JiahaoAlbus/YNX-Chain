package main

import (
	"errors"
	"io"
)

// readOrdinaryInput preserves the original regular-file and size checks. On
// supported Unix systems the open itself is nonblocking, so a FIFO cannot
// hold ordinary load setup before the regular-file check is reached.
func readOrdinaryInput(path string, limit int64) ([]byte, error) {
	f, err := openOrdinaryInput(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > limit {
		return nil, errors.New("input must be a regular file within the size limit")
	}
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, errors.New("input exceeds size limit")
	}
	return data, nil
}
