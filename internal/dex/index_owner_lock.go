package dex

import (
	"os"
	"sync"
)

// IndexOwnerLock is a process-lifetime local writer exclusion, not a distributed
// lease, authenticated directory holder, rollback fence or multi-instance DB.
type IndexOwnerLock struct {
	mu       sync.Mutex
	file     *os.File
	target   string
	closed   bool
	closeErr error
}

func (lock *IndexOwnerLock) Target() string { return lock.target }

// Close chooses physical close once. It never deletes or rewrites the lock file.
func (lock *IndexOwnerLock) Close() error {
	lock.mu.Lock()
	defer lock.mu.Unlock()
	if lock.closed {
		return lock.closeErr
	}
	lock.closed = true
	lock.closeErr = lock.file.Close()
	return lock.closeErr
}
