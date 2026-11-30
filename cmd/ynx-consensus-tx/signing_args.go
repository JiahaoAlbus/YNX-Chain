package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"strings"
)

type transactionOptions struct {
	KeyPath              string
	ChainID              int64
	To                   string
	Amount               int64
	Nonce                uint64
	Envelope             string
	Format               string
	GasPrice             uint64
	MaxPriorityFeePerGas uint64
	MaxFeePerGas         uint64
}

func parseSigningArguments(args []string, diagnostics io.Writer) (transactionOptions, error) {
	var options transactionOptions
	flags := flag.NewFlagSet("ynx-consensus-tx", flag.ContinueOnError)
	flags.SetOutput(diagnostics)
	flags.Usage = func() {
		fmt.Fprintln(diagnostics, "Use --build-info by itself to print the executable's embedded build metadata.")
		fmt.Fprintln(diagnostics, "Use wrap-pq-whole -wire <signed file> [-format raw|json] to wrap an already signed PQ batch.")
		fmt.Fprintln(diagnostics, "Use read-pq-whole-account -wire <signed file> -rpc <Comet URL> to read the sender's committed account.")
		fmt.Fprintln(diagnostics, "Use submit-pq-whole -wire <signed file> -rpc <Comet URL> -attempt-dir <existing directory> for one CheckTx submission.")
		fmt.Fprintln(diagnostics, "Use read-pq-whole-attempt -wire <signed file> -attempt-dir <same directory> for offline recovery.")
		flags.PrintDefaults()
	}
	flags.StringVar(&options.KeyPath, "key", "", "mode-0600 raw 32-byte secp256k1 private key file")
	flags.Int64Var(&options.ChainID, "chain-id", 6423, "numeric YNX chain ID")
	flags.StringVar(&options.To, "to", "", "recipient address in canonical 0x or checksummed ynx1 format")
	flags.Int64Var(&options.Amount, "amount", 0, "positive YNXT amount")
	flags.Uint64Var(&options.Nonce, "nonce", 0, "next native nonce or current Ethereum account nonce")
	flags.StringVar(&options.Envelope, "envelope", "ynx", "transaction envelope: ynx, eip155, eip2930, or eip1559")
	flags.StringVar(&options.Format, "format", "raw", "output format: raw or json")
	flags.Uint64Var(&options.GasPrice, "gas-price", 0, "gas price for bounded EIP-155 or EIP-2930 transfers")
	flags.Uint64Var(&options.MaxPriorityFeePerGas, "max-priority-fee-per-gas", 0, "priority fee cap for bounded EIP-1559 transfers")
	flags.Uint64Var(&options.MaxFeePerGas, "max-fee-per-gas", 0, "maximum fee cap for bounded EIP-1559 transfers")
	if err := flags.Parse(args); err != nil {
		return transactionOptions{}, err
	}
	if flags.NArg() != 0 {
		err := errors.New("unexpected positional arguments; use --help for signing options and subcommands")
		fmt.Fprintln(diagnostics, err)
		return transactionOptions{}, err
	}
	options.KeyPath = strings.TrimSpace(options.KeyPath)
	return options, nil
}
