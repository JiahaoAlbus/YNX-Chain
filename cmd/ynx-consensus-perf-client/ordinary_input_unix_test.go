//go:build darwin || linux

package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestOrdinaryInputRegularFilesAndBounds(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "input")
	if err := os.WriteFile(file, []byte("abcd"), 0600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "link")
	if err := os.Symlink(file, link); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{file, link} {
		got, err := readOrdinaryInput(path, 4)
		if err != nil || string(got) != "abcd" {
			t.Fatalf("regular input %q: %q %v", path, got, err)
		}
		if _, err := readOrdinaryInput(path, 3); err == nil || err.Error() != "input must be a regular file within the size limit" {
			t.Fatalf("size rejection %q: %v", path, err)
		}
	}
	if _, err := readOrdinaryInput(dir, 4); err == nil || err.Error() != "input must be a regular file within the size limit" {
		t.Fatalf("directory rejection: %v", err)
	}
	if _, err := readOrdinaryInput(filepath.Join(dir, "missing"), 4); !os.IsNotExist(err) {
		t.Fatalf("missing-file error: %v", err)
	}
}

func TestOrdinaryInputFIFODoesNotBlock(t *testing.T) {
	// The argument is supplied only by the child invocation below. A pre-set
	// environment variable alone must not skip the parent FIFO setup.
	child := len(os.Args) > 1 && os.Args[len(os.Args)-1] == "ynx-ordinary-input-fifo-child"
	if child {
		childPath := os.Getenv("YNX_ORDINARY_INPUT_FIFO_CHILD")
		if childPath == "" {
			t.Fatal("missing FIFO child path")
		}
		if _, err := readOrdinaryInput(childPath, 4); err == nil || err.Error() != "input must be a regular file within the size limit" {
			t.Fatalf("FIFO rejection: %v", err)
		}
		return
	}
	dir := t.TempDir()
	fifo := filepath.Join(dir, "input.fifo")
	if err := syscall.Mkfifo(fifo, 0600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "fifo-link")
	if err := os.Symlink(fifo, link); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{fifo, link} {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestOrdinaryInputFIFODoesNotBlock$", "--", "ynx-ordinary-input-fifo-child")
		cmd.Env = append(os.Environ(), "YNX_ORDINARY_INPUT_FIFO_CHILD="+path)
		output, err := cmd.CombinedOutput()
		timedOut := ctx.Err() != nil
		cancel()
		if timedOut || err != nil || !strings.Contains(string(output), "PASS") {
			t.Fatalf("FIFO child timeout=%v error=%v output=%s", timedOut, err, output)
		}
	}
}
