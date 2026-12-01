//go:build unix

package chain

import (
	"errors"
	"fmt"
	"os"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

func TestIDEArtifactReadDoesNotHoldStateLock(t *testing.T) {
	t.Chdir(t.TempDir())
	if err := os.WriteFile(contractCompilerConfigPath, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	const path = "runtime.json"
	if err := unix.Mkfifo(path, 0o600); err != nil {
		t.Fatal(err)
	}
	const address = "0x0000000000000000000000000000000000000001"
	// Return slot zero and the current block timestamp as two ABI words.
	const bytecode = "0x5f545f524260205260405ff3"
	zero := fmt.Sprintf("0x%064x", 0)
	d := NewDevnet(DefaultNetworkConfig("devnet"))
	d.blocks[len(d.blocks)-1].Time = time.Unix(123, 0)
	initial := ContractArtifact{
		Address: address, ArtifactKind: contractPinnedArtifactKind,
		CompilerArtifact: &ContractCompilerArtifact{
			ArtifactPath: path, DeployedBytecodeHash: hashParts("solc-deployed-bytecode", bytecode),
		},
		RuntimeStorage: map[string]string{zero: fmt.Sprintf("0x%064x", 7)},
		Functions: []ContractFunctionABI{{
			Name: "read", Signature: "read()", Selector: "0x12345678", StateMutability: "view",
			Outputs: []string{"uint256", "uint256"}, BytecodeSelectorMatched: true,
		}},
	}
	d.contracts[address] = initial

	type observation struct {
		result ContractCallResult
		err    error
	}
	done := make(chan observation, 1)
	go func() {
		result, err := d.CallContract(address, "read")
		done <- observation{result, err}
	}()

	// A FIFO writer can open only after the preview has reached the file read.
	// Withhold the payload until after testing the state lock.
	var writer *os.File
	deadline := time.NewTimer(3 * time.Second)
	defer deadline.Stop()
	ticker := time.NewTicker(time.Millisecond)
	defer ticker.Stop()
	for writer == nil {
		file, err := os.OpenFile(path, os.O_WRONLY|unix.O_NONBLOCK, 0)
		switch {
		case err == nil:
			writer = file
		case !errors.Is(err, unix.ENXIO):
			t.Fatal(err)
		default:
			select {
			case got := <-done:
				t.Fatalf("preview returned before opening its artifact: %+v", got)
			case <-deadline.C:
				t.Fatal("preview never opened the artifact")
			case <-ticker.C:
			}
		}
	}
	defer writer.Close()

	if d.mu.TryLock() {
		updated := initial
		updated.RuntimeStorage = map[string]string{zero: fmt.Sprintf("0x%064x", 9)}
		d.contracts[address] = updated
		d.blocks = append(d.blocks, Block{Time: time.Unix(456, 0)})
		d.mu.Unlock()
	} else {
		t.Error("preview held the Devnet state lock while waiting on its compiler artifact")
	}
	if _, err := fmt.Fprintf(writer, `{"deployedBytecode":%q}`, bytecode); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	select {
	case got := <-done:
		if got.err != nil || got.result.EncodedResult != fmt.Sprintf("0x%064x%064x", 7, 123) {
			t.Fatalf("preview did not retain its original storage and block: %+v", got)
		}
	case <-deadline.C:
		t.Fatal("preview did not finish after the artifact was supplied")
	}
	if t.Failed() {
		return
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(fmt.Sprintf(`{"deployedBytecode":%q}`, bytecode)), 0o600); err != nil {
		t.Fatal(err)
	}
	got, err := d.CallContract(address, "read")
	if err != nil || got.EncodedResult != fmt.Sprintf("0x%064x%064x", 9, 456) {
		t.Fatalf("later preview did not observe the new storage and block: %+v (%v)", got, err)
	}

}
