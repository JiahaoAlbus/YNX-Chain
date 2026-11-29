package main

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	cmttypes "github.com/cometbft/cometbft/types"
)

const pqWholeAttemptSchema = "ynx-consensus-pq-whole-attempt/v1"

type pqWholeAttempt struct {
	Schema              string  `json:"schema"`
	BatchHash           string  `json:"batchHash"`
	ABCITransactionHash string  `json:"abciTransactionHash"`
	NativeGenesisHash   string  `json:"nativeGenesisHash"`
	Status              string  `json:"status"`
	CheckTxCode         *uint32 `json:"checkTxCode,omitempty"`
	CheckTxLog          string  `json:"checkTxLog,omitempty"`
	Error               string  `json:"error,omitempty"`
}

func runSubmitPQWhole(args []string, output, diagnostics io.Writer) error {
	flags := flag.NewFlagSet("submit-pq-whole", flag.ContinueOnError)
	flags.SetOutput(diagnostics)
	wirePath := flags.String("wire", "", "original signed native PQ Whole file")
	directory := flags.String("attempt-dir", "", "existing directory for this batch's durable attempt record")
	rpc := flags.String("rpc", "", "HTTP or HTTPS URL of the intended Comet RPC")
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if *wirePath == "" || *directory == "" || *rpc == "" || flags.NArg() != 0 {
		return errors.New("submit-pq-whole requires -wire, -rpc and -attempt-dir with no positional arguments")
	}
	endpoint, err := parseWholeRPCURL(*rpc)
	if err != nil {
		return err
	}
	attempt, payload, path, err := originalWholeAttempt(*wirePath, *directory)
	if err != nil {
		return err
	}
	saved, err := readWholeAttempt(path, attempt)
	if !errors.Is(err, os.ErrNotExist) {
		if err != nil {
			return err
		}
		return writeSubmissionResult(output, saved)
	}
	client, err := newWholeRPCClient(endpoint)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := readWholeRPCIdentity(ctx, client, attempt.NativeGenesisHash); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	// The record exists and is durable before the first possible submission.
	// A concurrent command cannot claim the same original in this directory.
	initial, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if errors.Is(err, os.ErrExist) {
		saved, err := readWholeAttempt(path, attempt)
		if err != nil {
			return err
		}
		return writeSubmissionResult(output, saved)
	}
	if err != nil {
		return fmt.Errorf("reserve original Whole attempt: %w", err)
	}
	if err := writeSyncedWholeAttempt(initial, attempt); err != nil {
		return fmt.Errorf("retain original Whole attempt before submission: %w", err)
	}
	if err := syncWholeAttemptDirectory(*directory); err != nil {
		return fmt.Errorf("retain original Whole attempt directory before submission: %w", err)
	}

	result, err := client.BroadcastTxSync(ctx, payload)
	switch {
	case err != nil:
		attempt.Error = boundedWholeAttemptText(fmt.Sprintf("CheckTx response unavailable: %v", err))
	case !bytes.Equal(result.Hash, cmttypes.Tx(payload).Hash()):
		attempt.Error = "CheckTx response hash differs from the original ABCI transaction"
	default:
		attempt.Status, attempt.CheckTxCode, attempt.CheckTxLog = "checktx_accepted", &result.Code, boundedWholeAttemptText(result.Log)
		attempt.Error = ""
		if result.Code != 0 {
			attempt.Status = "checktx_rejected"
		}
	}
	if err := saveWholeAttemptOutcome(path, attempt); err != nil {
		retainErr := fmt.Errorf("could not retain CheckTx outcome for %s; read original attempt before any further action: %w", attempt.ABCITransactionHash, err)
		if attempt.Error != "" {
			return errors.Join(retainErr, errors.New(attempt.Error))
		}
		return retainErr
	}
	return writeSubmissionResult(output, attempt)
}

func boundedWholeAttemptText(value string) string {
	const limit = 4096
	if len(value) > limit {
		return value[:limit]
	}
	return value
}

func runReadPQWholeAttempt(args []string, output, diagnostics io.Writer) error {
	flags := flag.NewFlagSet("read-pq-whole-attempt", flag.ContinueOnError)
	flags.SetOutput(diagnostics)
	wirePath := flags.String("wire", "", "original signed native PQ Whole file")
	directory := flags.String("attempt-dir", "", "directory used for the original Whole submission")
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if *wirePath == "" || *directory == "" || flags.NArg() != 0 {
		return errors.New("read-pq-whole-attempt requires -wire and -attempt-dir with no positional arguments")
	}
	identity, _, path, err := originalWholeAttempt(*wirePath, *directory)
	if err != nil {
		return err
	}
	saved, err := readWholeAttempt(path, identity)
	if err != nil {
		return err
	}
	return json.NewEncoder(output).Encode(saved)
}

func originalWholeAttempt(wirePath, directory string) (pqWholeAttempt, []byte, string, error) {
	wire, whole, err := readSignedPQWhole(wirePath)
	if err != nil {
		return pqWholeAttempt{}, nil, "", err
	}
	payload, err := consensus.EncodePQTransaction(consensus.PQWholeType, wire)
	if err != nil {
		return pqWholeAttempt{}, nil, "", err
	}
	record := pqWholeAttempt{
		Schema: pqWholeAttemptSchema, BatchHash: consensus.SignedTransactionHash(wire),
		ABCITransactionHash: consensus.SignedTransactionHash(payload), NativeGenesisHash: hex.EncodeToString(whole.Certificate.ChainID),
		Status: "unknown", Error: "CheckTx response has not been recorded",
	}
	path := filepath.Join(directory, strings.TrimPrefix(record.ABCITransactionHash, "0x")+".json")
	return record, payload, path, nil
}

func readWholeAttempt(path string, identity pqWholeAttempt) (pqWholeAttempt, error) {
	f, err := os.Open(path)
	if err != nil {
		return identity, err
	}
	defer f.Close()
	const limit = 64 << 10
	raw, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return identity, fmt.Errorf("read saved Whole attempt: %w", err)
	}
	var saved pqWholeAttempt
	if len(raw) > limit || json.Unmarshal(raw, &saved) != nil || saved.Schema != identity.Schema ||
		saved.BatchHash != identity.BatchHash || saved.ABCITransactionHash != identity.ABCITransactionHash ||
		saved.NativeGenesisHash != identity.NativeGenesisHash {
		return identity, errors.New("saved Whole attempt could not be bound to the original signed file")
	}
	switch saved.Status {
	case "unknown":
		if saved.CheckTxCode == nil && saved.Error != "" {
			return saved, nil
		}
	case "checktx_accepted", "checktx_rejected":
		if saved.CheckTxCode != nil && (*saved.CheckTxCode == 0) == (saved.Status == "checktx_accepted") && saved.Error == "" {
			return saved, nil
		}
	}
	return identity, errors.New("saved Whole attempt has an invalid CheckTx outcome")
}

func writeSubmissionResult(output io.Writer, attempt pqWholeAttempt) error {
	if err := json.NewEncoder(output).Encode(attempt); err != nil {
		return err
	}
	if attempt.Status == "unknown" {
		return errors.New(attempt.Error)
	}
	if attempt.Status == "checktx_rejected" {
		return fmt.Errorf("CheckTx rejected the original Whole with code %d", *attempt.CheckTxCode)
	}
	return nil
}

func writeSyncedWholeAttempt(file *os.File, attempt pqWholeAttempt) error {
	err := json.NewEncoder(file).Encode(attempt)
	if err == nil {
		err = file.Sync()
	}
	return errors.Join(err, file.Close())
}

func saveWholeAttemptOutcome(path string, attempt pqWholeAttempt) error {
	dir := filepath.Dir(path)
	file, err := os.CreateTemp(dir, ".whole-outcome-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	if err := writeSyncedWholeAttempt(file, attempt); err != nil {
		return err
	}
	if err := os.Rename(file.Name(), path); err != nil {
		return err
	}
	return syncWholeAttemptDirectory(dir)
}

func syncWholeAttemptDirectory(path string) error {
	dir, err := os.Open(path)
	if err != nil {
		return err
	}
	return errors.Join(dir.Sync(), dir.Close())
}
