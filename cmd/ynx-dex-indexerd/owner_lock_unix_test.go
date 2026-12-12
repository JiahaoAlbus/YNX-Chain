//go:build darwin || linux

package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/dex"
)

func TestIndexerLockChild(t *testing.T) {
	if os.Getenv("YNX_DEX_DAEMON_LOCK_CHILD") != "1" {
		return
	}
	main()
}

func TestIndexerRetainsWriterDuringHTTPDrain(t *testing.T) {
	dir := t.TempDir()
	state := filepath.Join(dir, "state.json")
	tokenPath, err := filepath.Abs("../../token-lists/dex-testnet.json")
	if err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := listener.Addr().String()
	if err := listener.Close(); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestIndexerLockChild$")
	cmd.Env = append(os.Environ(), "YNX_DEX_DAEMON_LOCK_CHILD=1", "YNX_DEX_STATE_HMAC_SECRET="+base64.RawStdEncoding.EncodeToString(bytes.Repeat([]byte{1}, 32)), "YNX_DEX_STATE_PATH="+state, "YNX_DEX_TOKEN_LIST_PATH="+tokenPath, "YNX_DEX_INDEXER_INGESTION_KEY="+strings.Repeat("i", 32), "DEX_FACTORY_ADDRESS=", "YNX_DEX_NATIVE_REST_URL=", "YNX_DEX_FINANCE_READ_KEY=", "YNX_DEX_WALLET_INTROSPECTION_URL=", "YNX_DEX_HTTP_ADDR="+address)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	finished := make(chan error, 1)
	go func() { finished <- cmd.Wait() }()
	var conn net.Conn
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		conn, err = net.DialTimeout("tcp", address, 100*time.Millisecond)
		if err == nil {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if err != nil {
		cancel()
		<-finished
		t.Fatalf("child listener unavailable: %v %s", err, stderr.String())
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
	_, err = fmt.Fprintf(conn, "POST /internal/v1/events HTTP/1.1\r\nHost: %s\r\nX-YNX-DEX-Indexer-Key: %s\r\nContent-Length: 2\r\nExpect: 100-continue\r\n\r\n", address, strings.Repeat("i", 32))
	if err != nil {
		t.Fatal(err)
	}
	reader := bufio.NewReader(conn)
	line, err := reader.ReadString('\n')
	if err != nil || !strings.Contains(line, "100 Continue") {
		t.Fatalf("handler not entered: %q %v", line, err)
	}
	if _, err = reader.ReadString('\n'); err != nil {
		t.Fatal(err)
	}
	if _, err = conn.Write([]byte("{")); err != nil {
		t.Fatal(err)
	}
	if err = cmd.Process.Signal(os.Interrupt); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-finished:
		t.Fatalf("daemon released owner during active request: %v", err)
	case <-time.After(100 * time.Millisecond):
	}
	if extra, err := dex.AcquireIndexOwnerLock(state); err == nil {
		_ = extra.Close()
		t.Fatal("second writer acquired during HTTP drain")
	}
	if _, err = conn.Write([]byte("}")); err != nil {
		t.Fatal(err)
	}
	response, err := http.ReadResponse(reader, &http.Request{Method: http.MethodPost})
	if err != nil {
		t.Fatal(err)
	}
	_ = response.Body.Close()
	select {
	case err := <-finished:
		if err != nil {
			t.Fatalf("child drain failed: %v %s", err, stderr.String())
		}
	case <-ctx.Done():
		t.Fatal("child drain timed out")
	}
	lock, err := dex.AcquireIndexOwnerLock(state)
	if err != nil {
		t.Fatalf("writer lock not released after drain: %v", err)
	}
	if err := lock.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestIndexerNormalEntryRefusesHeldStateAndCursor(t *testing.T) {
	tokenPath, err := filepath.Abs("../../token-lists/dex-testnet.json")
	if err != nil {
		t.Fatal(err)
	}
	for _, kind := range []string{"state", "cursor"} {
		t.Run(kind, func(t *testing.T) {
			dir := t.TempDir()
			state := filepath.Join(dir, "state.json")
			cursor := filepath.Join(dir, "cursor.json")
			var original []byte
			target := state
			if kind == "state" {
				original = []byte("keep original state")
				if err := os.WriteFile(state, original, 0o600); err != nil {
					t.Fatal(err)
				}
			} else {
				target = cursor
			}
			lock, err := dex.AcquireIndexOwnerLock(target)
			if err != nil {
				t.Fatal(err)
			}
			defer lock.Close()
			cmd := exec.Command(os.Args[0], "-test.run=^TestIndexerLockChild$")
			cmd.Env = append(os.Environ(), "YNX_DEX_DAEMON_LOCK_CHILD=1", "YNX_DEX_STATE_HMAC_SECRET="+base64.RawStdEncoding.EncodeToString(bytes.Repeat([]byte{1}, 32)), "YNX_DEX_STATE_PATH="+state, "YNX_DEX_CURSOR_PATH="+cursor, "YNX_DEX_TOKEN_LIST_PATH="+tokenPath, "YNX_DEX_INDEXER_INGESTION_KEY="+strings.Repeat("i", 32), "DEX_FACTORY_ADDRESS=0x00000000000000000000000000000000000000f1", "DEX_INDEXER_START_BLOCK=1", "YNX_DEX_NATIVE_REST_URL=", "YNX_DEX_FINANCE_READ_KEY=", "YNX_DEX_WALLET_INTROSPECTION_URL=")
			output, err := cmd.CombinedOutput()
			if err == nil || !strings.Contains(string(output), "writer") || !strings.Contains(string(output), "already held") {
				t.Fatalf("normal entry did not refuse held %s: %v %s", kind, err, output)
			}
			if kind == "state" {
				after, err := os.ReadFile(state)
				if err != nil || !bytes.Equal(original, after) {
					t.Fatal("original state changed")
				}
			} else if _, err := os.Stat(state); !os.IsNotExist(err) {
				t.Fatalf("cursor conflict wrote state: %v", err)
			}
		})
	}
}
