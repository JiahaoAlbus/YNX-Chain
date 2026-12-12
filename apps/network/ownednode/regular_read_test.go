//go:build darwin || linux

package ownednode

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

func TestOpenRegularReadRefusesReplacementWithoutBlocking(t *testing.T) {
	dir := t.TempDir()
	original := filepath.Join(dir, "original")
	if err := os.WriteFile(original, []byte("pinned public input"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, kind := range []string{"fifo", "symlink"} {
		t.Run(kind, func(t *testing.T) {
			path := filepath.Join(dir, "selected-"+kind)
			if err := os.Link(original, path); err != nil {
				t.Fatal(err)
			}
			if _, err := os.Lstat(path); err != nil {
				t.Fatal(err)
			}
			if err := os.Remove(path); err != nil {
				t.Fatal(err)
			}
			var err error
			if kind == "fifo" {
				err = unix.Mkfifo(path, 0600)
			} else {
				err = os.Symlink(original, path)
			}
			if err != nil {
				t.Fatal(err)
			}
			done := make(chan error, 1)
			go func() {
				file, err := openRegularRead(path)
				if file != nil {
					_ = file.Close()
				}
				done <- err
			}()
			select {
			case err := <-done:
				if !errors.Is(err, ErrUnsafePath) && !errors.Is(err, unix.ELOOP) {
					t.Fatalf("unexpected replacement result: %v", err)
				}
			case <-time.After(2 * time.Second):
				// Unblock the reader so a regression leaves no goroutine behind.
				fd, err := unix.Open(path, unix.O_WRONLY|unix.O_NONBLOCK|unix.O_CLOEXEC, 0)
				if err == nil {
					_ = unix.Close(fd)
				}
				t.Fatal("replacement blocked original node input open")
			}
		})
	}
}
