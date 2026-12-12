// Offline SDK interoperability test only. The registration is a disposable
// fixture, independent of the certificate. No ledger, RPC or admission is used.
package main

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strconv"

	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch"
)

type fixture struct {
	Network, Owner, Recipient, Algorithm string
	PKA, PKB, Envelope                   []byte // public bytes, standard base64
}

type result struct {
	Amount, Fee, Nonce   string
	NativeHash, ABCIHash string
	Rejected             []string
}

func check(f fixture, amount uint64) (result, error) {
	var out result
	network, err := hex.DecodeString(f.Network)
	if err != nil {
		return out, err
	}
	policy := ynxauth.State{Version: ynxauth.PolicyVersion, NetworkID: network, EnableAt: 1,
		Records: []ynxauth.Record{{Owner: f.Owner, AlgorithmVersion: f.Algorithm, PKA: f.PKA, PKB: f.PKB,
			Revision: 1, RegisteredAt: 2, ActiveFrom: 3, LedgerNonce: 1}}}
	if err := policy.Validate(network); err != nil {
		return out, err
	}
	tx, wire, err := consensus.DecodePQTransaction(f.Envelope)
	if err != nil {
		return out, err
	}
	if tx.Type != consensus.PQTransferType {
		return out, errors.New("wrong transfer envelope")
	}
	member, err := ynxbatch.DecodeMember(wire)
	if err != nil {
		return out, err
	}
	if member.Certificate.N != 1 || member.Index != 0 || len(member.PathA)+len(member.PathB) != 0 {
		return out, errors.New("expected standalone transfer")
	}
	actual, err := ynxauth.DecodeTransfer(member.Message)
	if err != nil {
		return out, err
	}
	expected := ynxauth.Transfer{ChainID: network, NativeChainID: 6423, From: f.Owner, To: f.Recipient,
		Amount: amount, Fee: uint64(consensus.SignedTransactionFeeYNXT), Nonce: 2}
	message, err := expected.SigningBytes()
	if err != nil {
		return out, err
	}
	if !bytes.Equal(message, member.Message) || !bytes.Equal(actual.ChainID, network) ||
		actual.NativeChainID != expected.NativeChainID || actual.From != expected.From || actual.To != expected.To ||
		actual.Amount != amount || actual.Fee != 1 || actual.Nonce != expected.Nonce {
		return out, errors.New("signed fields differ from the integer ledger transfer")
	}
	verify := func(p ynxauth.State, msg, body []byte, height uint64) error {
		return p.VerifyMember(f.Owner, ynxauth.TransactionPurpose, msg, body, height)
	}
	if err := verify(policy, message, wire, 6); err != nil {
		return out, fmt.Errorf("original: %w", err)
	}
	out = result{Amount: strconv.FormatUint(actual.Amount, 10), Fee: strconv.FormatUint(actual.Fee, 10),
		Nonce: strconv.FormatUint(actual.Nonce, 10), NativeHash: consensus.SignedTransactionHash(wire),
		ABCIHash: consensus.SignedTransactionHash(f.Envelope)}

	// Each negative keeps a well-formed standalone transfer and changes only
	// one signature. A framing failure cannot pass as a signature rejection.
	for _, branch := range []string{"sigmaA", "sigmaB"} {
		changed, err := ynxbatch.DecodeMember(wire)
		if err != nil {
			return out, err
		}
		if branch == "sigmaA" {
			changed.Certificate.SigmaA[0] ^= 1
		} else {
			changed.Certificate.SigmaB[0] ^= 1
		}
		bad, err := ynxbatch.EncodeMember(changed)
		if err != nil {
			return out, err
		}
		if !errors.Is(verify(policy, message, bad, 6), ynxbatch.ErrInvalidSignature) {
			return out, fmt.Errorf("expected cryptographic rejection of %s", branch)
		}
		out.Rejected = append(out.Rejected, branch)
	}
	altered := expected
	altered.Amount++
	if amount == 5 {
		altered.Amount = 5_000_000_000_000_000_000
	} // accidental wei scaling
	other, err := altered.SigningBytes()
	if err != nil {
		return out, err
	}
	if verify(policy, other, wire, 6) == nil {
		return out, errors.New("changed ledger amount accepted")
	}
	if verify(policy, message, wire, 2) == nil {
		return out, errors.New("inactive registration accepted")
	}
	mismatch := policy.Clone()
	mismatch.Records[0].PKB[0] ^= 1
	if verify(mismatch, message, wire, 6) == nil {
		return out, errors.New("different registered key accepted")
	}
	out.Rejected = append(out.Rejected, "amount", "preactivation", "registration")
	return out, nil
}

func run() error {
	const limit = 512 << 10
	raw, err := io.ReadAll(io.LimitReader(os.Stdin, limit+1))
	if err != nil || len(raw) > limit {
		return errors.New("invalid public fixture size")
	}
	var fixtures []fixture
	if err := json.Unmarshal(raw, &fixtures); err != nil {
		return err
	}
	amounts := []uint64{5, 9_007_199_254_740_993}
	if len(fixtures) != len(amounts) {
		return errors.New("expected both integer test cases")
	}
	var results []result
	for i, amount := range amounts {
		r, err := check(fixtures[i], amount)
		if err != nil {
			return fmt.Errorf("case %d: %w", i, err)
		}
		results = append(results, r)
	}
	return json.NewEncoder(os.Stdout).Encode(results)
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
