package main

import (
	"bytes"
	"errors"
	"flag"
	"strings"
	"testing"
)

func TestParseSigningArgumentsRejectsPositionals(t *testing.T) {
	for _, args := range [][]string{
		{"unknown-command", "-format", "json"},
		{"-key", "unused.fixture", "extra", "-format", "json"},
		{"-key", "unused.fixture", "--", "extra"},
	} {
		var diagnostics bytes.Buffer
		options, err := parseSigningArguments(args, &diagnostics)
		if err == nil || options != (transactionOptions{}) {
			t.Fatalf("expected positional argument rejection without signing options, got %v", err)
		}
		if !strings.Contains(diagnostics.String(), "unexpected positional arguments") {
			t.Fatalf("missing positional argument diagnostic: %s", diagnostics.String())
		}
	}
}

func TestParseSigningArgumentsPreservesOptions(t *testing.T) {
	var diagnostics bytes.Buffer
	options, err := parseSigningArguments([]string{
		"-key", " unused.fixture ", "-chain-id", "42", "-to", "recipient", "-amount", "7", "-nonce", "3",
		"-envelope", "eip1559", "-format", "json", "-max-priority-fee-per-gas", "2", "-max-fee-per-gas", "9", "--",
	}, &diagnostics)
	want := transactionOptions{
		KeyPath: "unused.fixture", ChainID: 42, To: "recipient", Amount: 7, Nonce: 3,
		Envelope: "eip1559", Format: "json", MaxPriorityFeePerGas: 2, MaxFeePerGas: 9,
	}
	if err != nil || options != want || diagnostics.Len() != 0 {
		t.Fatalf("valid options differed: %+v, %v, %q", options, err, diagnostics.String())
	}

	options, err = parseSigningArguments(nil, &diagnostics)
	want = transactionOptions{ChainID: 6423, Envelope: "ynx", Format: "raw"}
	if err != nil || options != want {
		t.Fatalf("defaults differed: %+v, %v", options, err)
	}
}

func TestParseSigningArgumentsHelpAndInvalidFlag(t *testing.T) {
	var diagnostics bytes.Buffer
	_, err := parseSigningArguments([]string{"--help"}, &diagnostics)
	if !errors.Is(err, flag.ErrHelp) || !strings.Contains(diagnostics.String(), "read-pq-whole-attempt") {
		t.Fatalf("expected help with recovery subcommand: %v, %q", err, diagnostics.String())
	}
	diagnostics.Reset()
	_, err = parseSigningArguments([]string{"-unknown"}, &diagnostics)
	if err == nil || errors.Is(err, flag.ErrHelp) || !strings.Contains(diagnostics.String(), "flag provided but not defined") {
		t.Fatalf("expected invalid flag diagnostic: %v, %q", err, diagnostics.String())
	}
}
