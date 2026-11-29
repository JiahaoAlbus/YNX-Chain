package main

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch"
)

type pqWholeEnvelopeOutput struct {
	Schema              string `json:"schema"`
	Envelope            string `json:"envelope"`
	PayloadHex          string `json:"payloadHex"`
	BatchHash           string `json:"batchHash"`
	ABCITransactionHash string `json:"abciTransactionHash"`
	Members             uint32 `json:"members"`
}

func runWrapPQWhole(args []string, output, diagnostics io.Writer) error {
	flags := flag.NewFlagSet("wrap-pq-whole", flag.ContinueOnError)
	flags.SetOutput(diagnostics)
	path := flags.String("wire", "", "regular file containing one already signed native PQ Whole")
	format := flags.String("format", "raw", "output format: raw or json")
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if *path == "" || flags.NArg() != 0 {
		return errors.New("wrap-pq-whole requires -wire and no positional arguments")
	}
	if *format != "raw" && *format != "json" {
		return errors.New("-format must be raw or json")
	}
	wire, whole, err := readSignedPQWhole(*path)
	if err != nil {
		return err
	}
	payload, err := consensus.EncodePQTransaction(consensus.PQWholeType, wire)
	if err != nil {
		return err
	}
	if *format == "json" {
		return json.NewEncoder(output).Encode(pqWholeEnvelopeOutput{
			Schema: "ynx-consensus-pq-whole-envelope/v1", Envelope: consensus.PQWholeType,
			PayloadHex: "0x" + hex.EncodeToString(payload),
			BatchHash:  consensus.SignedTransactionHash(wire), ABCITransactionHash: consensus.SignedTransactionHash(payload),
			Members: whole.Certificate.N,
		})
	}
	written, err := output.Write(payload)
	if err == nil && written != len(payload) {
		return io.ErrShortWrite
	}
	return err
}

func readSignedPQWhole(path string) ([]byte, ynxbatch.Whole, error) {
	const maxWireBytes = min(chain.MaxPQBatchBytes, ynxbatch.MaxWholeBytes)
	info, err := os.Stat(path)
	if err != nil {
		return nil, ynxbatch.Whole{}, fmt.Errorf("stat signed Whole: %w", err)
	}
	if !info.Mode().IsRegular() || info.Size() == 0 || info.Size() > int64(maxWireBytes) {
		return nil, ynxbatch.Whole{}, errors.New("signed Whole must be a non-empty regular file within the protocol size limit")
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, ynxbatch.Whole{}, fmt.Errorf("open signed Whole: %w", err)
	}
	defer file.Close()
	wire, err := io.ReadAll(io.LimitReader(file, int64(maxWireBytes)+1))
	if err != nil {
		return nil, ynxbatch.Whole{}, fmt.Errorf("read signed Whole: %w", err)
	}
	if len(wire) == 0 || len(wire) > maxWireBytes {
		return nil, ynxbatch.Whole{}, errors.New("signed Whole is empty or exceeds the protocol size limit")
	}
	// The CLI converts the original wire. The node checks account policy and
	// both signatures at the actual execution height.
	whole, err := ynxbatch.DecodeWhole(wire)
	if err != nil {
		return nil, ynxbatch.Whole{}, fmt.Errorf("decode signed Whole: %w", err)
	}
	if whole.Certificate.Purpose != ynxauth.TransactionPurpose {
		return nil, ynxbatch.Whole{}, errors.New("signed Whole must use the native transaction purpose")
	}
	return wire, whole, nil
}
