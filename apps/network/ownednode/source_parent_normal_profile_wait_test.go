//go:build cgo && (darwin || linux)

package ownednode

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	profile "github.com/JiahaoAlbus/YNX-Chain/packages/wallet-auth/go/sourceparentprofile"
)

// The gate controls only worker scheduling. The worker acquires and closes the
// actual Root-empty C actor; it never supplies a qualified profile or Source.
func TestOriginalProfilePendingWorkerRetainsCustodyAcrossCloseDeadline(t *testing.T) {
	m, _ := managerCaptureDATAFixture(t)
	release := make(chan struct{})
	var once sync.Once
	unblock := func() { once.Do(func() { close(release) }) }
	defer unblock()
	p := &originalSourceParentNormalProfile{}
	p.work = beginOriginalSourceParentProfileWork(func() originalSourceParentProfileResult {
		<-release
		code, err := profile.AcquireOriginalParentProfile()
		return originalSourceParentProfileResult{code: code, err: err}
	})
	m.mu.Lock()
	m.originalSourceParentProfile = p
	m.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	began := time.Now()
	err := m.Close(ctx)
	if !errors.Is(err, ErrReconcile) || !errors.Is(err, context.DeadlineExceeded) || time.Since(began) > time.Second {
		t.Fatal("profile wait did not return bounded pending", err, time.Since(began))
	}
	m.mu.Lock()
	retained := m.originalSourceParentProfile == p && p.work != nil && !m.released && m.closed
	m.mu.Unlock()
	if !retained {
		t.Fatal("deadline discarded genuine worker custody or reopened admission")
	}
	unblock()
	finish, stop := context.WithTimeout(context.Background(), 5*time.Second)
	defer stop()
	if err = m.Close(finish); err != nil {
		t.Fatal(err)
	}
	if !m.PhysicalReleased() || !p.physicallyClosed || !errors.Is(p.first, context.DeadlineExceeded) {
		t.Fatal("same pending owner did not drain or lost first cause", p.first)
	}
}

func TestOriginalProfileConcurrentCloseSharesSamePhysicalCleanup(t *testing.T) {
	m, _ := managerCaptureDATAFixture(t)
	release := make(chan struct{})
	var once sync.Once
	unblock := func() { once.Do(func() { close(release) }) }
	defer unblock()
	p := &originalSourceParentNormalProfile{}
	p.work = beginOriginalSourceParentProfileWork(func() originalSourceParentProfileResult {
		<-release
		code, err := profile.AcquireOriginalParentProfile()
		return originalSourceParentProfileResult{code: code, err: err}
	})
	m.mu.Lock()
	m.originalSourceParentProfile = p
	m.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	done := make(chan error, 2)
	for i := 0; i < 2; i++ {
		go func() { done <- m.Close(ctx) }()
	}
	// Observe actual Close sealing the Manager before releasing the worker.
	for {
		m.mu.Lock()
		closed := m.closed
		m.mu.Unlock()
		if closed {
			break
		}
		select {
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		case <-time.After(time.Millisecond):
		}
	}
	unblock()
	for i := 0; i < 2; i++ {
		select {
		case err := <-done:
			if err != nil {
				t.Fatal(err)
			}
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
	if !m.PhysicalReleased() || !p.physicallyClosed {
		t.Fatal("concurrent Close lost original physical owner")
	}
}
