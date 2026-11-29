package main

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/url"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/accountaddress"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	rpcclient "github.com/cometbft/cometbft/rpc/client"
	rpchttp "github.com/cometbft/cometbft/rpc/client/http"
)

type pqWholeAccountObservation struct {
	Schema              string                  `json:"schema"`
	Status              string                  `json:"status"`
	BatchHash           string                  `json:"batchHash"`
	ABCITransactionHash string                  `json:"abciTransactionHash"`
	Owner               string                  `json:"owner"`
	Account             *pqWholeAccountSnapshot `json:"account,omitempty"`
	Error               string                  `json:"error,omitempty"`
}

type pqWholeAccountSnapshot struct {
	Height  int64  `json:"height,string"`
	AppHash string `json:"appHash"`
	Balance int64  `json:"balance,string"`
	Nonce   uint64 `json:"nonce,string"`
}

func runReadPQWholeAccount(args []string, output, diagnostics io.Writer) error {
	flags := flag.NewFlagSet("read-pq-whole-account", flag.ContinueOnError)
	flags.SetOutput(diagnostics)
	path := flags.String("wire", "", "file containing the original signed native PQ Whole")
	rpc := flags.String("rpc", "", "HTTP or HTTPS URL of the intended Comet RPC")
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if *path == "" || *rpc == "" || flags.NArg() != 0 {
		return errors.New("read-pq-whole-account requires -wire and -rpc with no positional arguments")
	}
	endpoint, err := url.Parse(*rpc)
	if err != nil || (endpoint.Scheme != "http" && endpoint.Scheme != "https") ||
		endpoint.Hostname() == "" || endpoint.User != nil || endpoint.Fragment != "" {
		return errors.New("-rpc must be an HTTP or HTTPS Comet URL without credentials or a fragment")
	}
	wire, whole, err := readSignedPQWhole(*path)
	if err != nil {
		return err
	}
	owner, err := accountaddress.Normalize(whole.Certificate.Owner)
	if err != nil {
		return fmt.Errorf("decode signed Whole owner: %w", err)
	}
	payload, err := consensus.EncodePQTransaction(consensus.PQWholeType, wire)
	if err != nil {
		return err
	}
	observation := pqWholeAccountObservation{
		Schema: "ynx-consensus-pq-whole-account/v1", Status: "unknown", Owner: owner,
		BatchHash: consensus.SignedTransactionHash(wire), ABCITransactionHash: consensus.SignedTransactionHash(payload),
	}
	snapshot, err := observeWholeOwnerAccount(endpoint.String(), owner, hex.EncodeToString(whole.Certificate.ChainID))
	if err != nil {
		observation.Error = err.Error()
		return errors.Join(json.NewEncoder(output).Encode(observation), err)
	}
	observation.Status, observation.Account = "observed", snapshot
	return json.NewEncoder(output).Encode(observation)
}

func observeWholeOwnerAccount(endpoint, owner, nativeGenesis string) (*pqWholeAccountSnapshot, error) {
	client, err := rpchttp.NewWithTimeout(endpoint, "/websocket", 5)
	if err != nil {
		return nil, fmt.Errorf("open Comet account reader: %w", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	identityResult, err := client.ABCIQuery(ctx, consensus.PQWalletIdentityPath, nil)
	if err != nil {
		return nil, fmt.Errorf("read Comet account network identity: %w", err)
	}
	var identity consensus.PQWalletIdentityView
	identityResponse := identityResult.Response
	if identityResponse.Code != 0 {
		return nil, fmt.Errorf("read Comet account network identity: ABCI code %d: %s", identityResponse.Code, identityResponse.Log)
	}
	if len(identityResponse.Value) > consensus.MaxPQWalletIdentityBytes {
		return nil, errors.New("Comet account network identity exceeds its protocol size limit")
	}
	if err := json.Unmarshal(identityResponse.Value, &identity); err != nil {
		return nil, fmt.Errorf("decode Comet account network identity: %w", err)
	}
	if err := consensus.ValidatePQWalletIdentityView(identity, identityResponse.Height); err != nil {
		return nil, fmt.Errorf("validate Comet account network identity: %w", err)
	}
	if identity.NativeGenesisHash != nativeGenesis {
		return nil, errors.New("Comet identity does not match the signed Whole's original native genesis")
	}
	result, err := client.ABCIQueryWithOptions(ctx, "/accounts/"+owner, nil, rpcclient.ABCIQueryOptions{Height: identityResponse.Height})
	if err != nil {
		return nil, fmt.Errorf("read original Whole owner account: %w", err)
	}
	response := result.Response
	if response.Code != 0 {
		return nil, fmt.Errorf("read original Whole owner account: ABCI code %d: %s", response.Code, response.Log)
	}
	var account struct {
		Address string
		Balance *int64
		Nonce   *uint64
	}
	if err := json.Unmarshal(response.Value, &account); err != nil {
		return nil, fmt.Errorf("decode original Whole owner account: %w", err)
	}
	if response.Height != identityResponse.Height {
		return nil, fmt.Errorf("account height %d differs from the observed network identity height %d", response.Height, identityResponse.Height)
	}
	if string(response.Key) != owner || account.Address != owner || account.Balance == nil || *account.Balance < 0 || account.Nonce == nil {
		return nil, errors.New("account query did not return the original Whole owner and a committed snapshot")
	}
	return &pqWholeAccountSnapshot{Height: response.Height, AppHash: identity.CurrentStateAppHash,
		Balance: *account.Balance, Nonce: *account.Nonce}, nil
}
