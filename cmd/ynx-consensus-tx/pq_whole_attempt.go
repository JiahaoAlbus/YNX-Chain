package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	cmtbytes "github.com/cometbft/cometbft/libs/bytes"
	rpchttp "github.com/cometbft/cometbft/rpc/client/http"
	jsonrpcclient "github.com/cometbft/cometbft/rpc/jsonrpc/client"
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
	AttemptID           string  `json:"attemptId,omitempty"`
	RecordBinding       string  `json:"recordBinding,omitempty"`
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
	original, payload, path, err := originalWholeAttempt(*wirePath, *directory)
	if err != nil {
		return err
	}
	root, err := os.OpenRoot(*directory)
	if err != nil {
		return fmt.Errorf("open original Whole attempt directory: %w", err)
	}
	defer root.Close()
	name := filepath.Base(path)
	saved, err := readWholeAttempt(root, name, original)
	if !errors.Is(err, os.ErrNotExist) {
		if err != nil {
			return err
		}
		return writeSubmissionResult(output, saved)
	}
	httpClient, err := newWholeHTTPClient(endpoint)
	if err != nil {
		return err
	}
	client, err := rpchttp.NewWithClient(endpoint.String(), "/websocket", httpClient)
	if err != nil {
		return err
	}
	broadcastClient, err := newWholeBroadcastClient(endpoint, httpClient)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := readWholeRPCIdentity(ctx, client, original.NativeGenesisHash); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return submitOriginalWhole(ctx, broadcastClient, root, name, original, payload, output)
}

// The caller checks the configured node before reserving the original attempt.
func submitOriginalWhole(ctx context.Context, broadcastClient *jsonrpcclient.Client, root *os.Root, name string, original pqWholeAttempt, payload []byte, output io.Writer) error {
	// The record exists and is durable before the first possible submission.
	// A concurrent command cannot claim the same original in this directory.
	attempt := original
	attempt.AttemptID = rand.Text()
	err := publishWholeAttempt(root, name, attempt)
	if errors.Is(err, os.ErrExist) {
		saved, err := readWholeAttempt(root, name, original)
		if err != nil {
			return err
		}
		return writeSubmissionResult(output, saved)
	}
	if err != nil {
		return fmt.Errorf("retain original Whole attempt before submission: %w", err)
	}

	// Comet's standard result type decodes an absent code as zero.
	var result struct {
		Code *uint32           `json:"code"`
		Hash cmtbytes.HexBytes `json:"hash"`
		Log  string            `json:"log"`
	}
	tx := cmttypes.Tx(payload)
	_, err = broadcastClient.Call(ctx, "broadcast_tx_sync", map[string]any{"tx": tx}, &result)
	switch {
	case err != nil:
		attempt.Error = boundedWholeAttemptText(fmt.Sprintf("CheckTx response unavailable: %v", err))
	case !bytes.Equal(result.Hash, tx.Hash()):
		attempt.Error = "CheckTx response hash differs from the original ABCI transaction"
	case result.Code == nil:
		attempt.Error = "CheckTx response did not include a code"
	default:
		attempt.Status, attempt.CheckTxCode, attempt.CheckTxLog = "checktx_accepted", result.Code, boundedWholeAttemptText(result.Log)
		attempt.Error = ""
		if *result.Code != 0 {
			attempt.Status = "checktx_rejected"
		}
	}
	if err := publishWholeAttempt(root, wholeAttemptOutcomeName(name), attempt); err != nil {
		retainErr := fmt.Errorf("could not retain CheckTx outcome for %s; read original attempt before any further action: %w", attempt.ABCITransactionHash, err)
		if attempt.Error != "" {
			retainErr = errors.Join(retainErr, errors.New(attempt.Error))
		}
		// Report UNKNOWN using the identity derived from the signed original.
		unresolved := unverifiedWholeAttempt(original, retainErr.Error())
		return errors.Join(retainErr, json.NewEncoder(output).Encode(unresolved))
	}
	return writeSubmissionResult(output, attempt)
}

func newWholeBroadcastClient(endpoint *url.URL, httpClient *http.Client) (*jsonrpcclient.Client, error) {
	client := *httpClient
	client.Transport = wholeBroadcastTransport{RoundTripper: httpClient.Transport}
	return jsonrpcclient.NewWithHTTPClient(endpoint.String(), &client)
}

// The CheckTx response is small relative to the signed batch. Bound the reply
// before Comet's JSON-RPC client reads it; a failed read leaves the attempt unknown.
const maxWholeBroadcastResponseBytes = 1 << 20

type wholeBroadcastTransport struct {
	http.RoundTripper
}

func (transport wholeBroadcastTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	response, err := transport.RoundTripper.RoundTrip(request)
	if err != nil {
		return nil, err
	}
	body, readErr := io.ReadAll(io.LimitReader(response.Body, maxWholeBroadcastResponseBytes+1))
	_ = response.Body.Close()
	if readErr != nil {
		return nil, readErr
	}
	if len(body) > maxWholeBroadcastResponseBytes {
		return nil, errors.New("CheckTx response exceeds the size limit")
	}
	response.Body = io.NopCloser(bytes.NewReader(body))
	return response, nil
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
	encoder := json.NewEncoder(output)
	reportUnresolved := func(cause error) error {
		observation := unverifiedWholeAttempt(identity, cause.Error())
		return errors.Join(cause, encoder.Encode(observation))
	}
	root, err := os.OpenRoot(*directory)
	if err != nil {
		return reportUnresolved(fmt.Errorf("open original Whole attempt directory: %w", err))
	}
	defer root.Close()
	saved, err := readWholeAttempt(root, filepath.Base(path), identity)
	if err != nil {
		return reportUnresolved(fmt.Errorf("read original Whole attempt record: %w", err))
	}
	return encoder.Encode(saved)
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

func wholeAttemptOutcomeName(name string) string {
	return strings.TrimSuffix(name, ".json") + ".outcome.json"
}

func readWholeAttempt(root *os.Root, name string, identity pqWholeAttempt) (pqWholeAttempt, error) {
	saved, err := readWholeAttemptRecord(root, name, identity)
	if errors.Is(err, os.ErrNotExist) {
		_, outcomeErr := root.Lstat(wholeAttemptOutcomeName(name))
		if outcomeErr == nil {
			return unverifiedWholeAttempt(identity, "outcome exists without a bound initial record"), nil
		}
		if !errors.Is(outcomeErr, os.ErrNotExist) {
			return identity, outcomeErr
		}
	}
	if err != nil || saved.Status != "unknown" || saved.AttemptID == "" || saved.RecordBinding != "" {
		return saved, err
	}
	outcome, err := readWholeAttemptRecord(root, wholeAttemptOutcomeName(name), saved)
	if errors.Is(err, os.ErrNotExist) {
		return saved, nil
	}
	return outcome, err
}

func readWholeAttemptRecord(root *os.Root, name string, identity pqWholeAttempt) (pqWholeAttempt, error) {
	info, err := root.Lstat(name)
	if err != nil {
		return identity, err
	}
	// The identifiers come from the signed file and its canonical envelope.
	// An unreadable record can prevent sending again, but cannot prove a send.
	unknown := func(reason string) (pqWholeAttempt, error) {
		return unverifiedWholeAttempt(identity, reason), nil
	}
	if !info.Mode().IsRegular() {
		return unknown("record is not a regular file")
	}
	f, err := root.Open(name)
	if err != nil {
		return unknown(err.Error())
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return unknown("record changed before it could be read")
	}
	const limit = 64 << 10
	raw, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return unknown(err.Error())
	}
	var saved pqWholeAttempt
	if len(raw) > limit {
		return unknown("record exceeds the size limit")
	}
	if err := json.Unmarshal(raw, &saved); err != nil {
		return unknown(err.Error())
	}
	if saved.Schema != identity.Schema ||
		saved.BatchHash != identity.BatchHash || saved.ABCITransactionHash != identity.ABCITransactionHash ||
		saved.NativeGenesisHash != identity.NativeGenesisHash || saved.RecordBinding != "" ||
		(identity.AttemptID != "" && saved.AttemptID != identity.AttemptID) {
		return unknown("record could not be bound to the original signed file")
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
	return unknown("record has an invalid CheckTx outcome")
}

func unverifiedWholeAttempt(identity pqWholeAttempt, reason string) pqWholeAttempt {
	identity.AttemptID, identity.RecordBinding = "", "unverified"
	identity.Error = boundedWholeAttemptText("saved Whole attempt is unresolved: " + reason)
	return identity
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

func publishWholeAttempt(root *os.Root, name string, attempt pqWholeAttempt) error {
	tempName := ".whole-record-" + rand.Text()
	file, err := root.OpenFile(tempName, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	defer root.Remove(tempName)
	if err := writeSyncedWholeAttempt(file, attempt); err != nil {
		return err
	}
	// Link only a complete file. Existing reservations and outcomes are immutable.
	if err := root.Link(tempName, name); err != nil {
		return err
	}
	return syncWholeAttemptDirectory(root)
}

func syncWholeAttemptDirectory(root *os.Root) error {
	dir, err := root.Open(".")
	if err != nil {
		return err
	}
	return errors.Join(dir.Sync(), dir.Close())
}
