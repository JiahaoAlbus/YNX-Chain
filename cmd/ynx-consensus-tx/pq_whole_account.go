package main

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/accountaddress"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	rpchttp "github.com/cometbft/cometbft/rpc/client/http"
	jsonrpcclient "github.com/cometbft/cometbft/rpc/jsonrpc/client"
	jsonrpctypes "github.com/cometbft/cometbft/rpc/jsonrpc/types"
)

type pqWholeAccountObservation struct {
	Schema              string                  `json:"schema"`
	Status              string                  `json:"status"`
	BatchHash           string                  `json:"batchHash"`
	ABCITransactionHash string                  `json:"abciTransactionHash"`
	Owner               string                  `json:"owner"`
	Account             *pqWholeAccountSnapshot `json:"account,omitempty"`
	Absence             *pqWholeAccountAbsence  `json:"absence,omitempty"`
	Error               string                  `json:"error,omitempty"`
}

type pqWholeAccountSnapshot struct {
	Height  int64  `json:"height,string"`
	AppHash string `json:"appHash"`
	Balance int64  `json:"balance,string"`
	Nonce   uint64 `json:"nonce,string"`
}

type pqWholeAccountAbsence struct {
	Height  int64  `json:"height,string"`
	AppHash string `json:"appHash"`
}

func (*pqWholeAccountAbsence) Error() string {
	return fmt.Sprintf("read original Whole owner account snapshot: ABCI code %d: %s",
		consensus.PQWalletNativeAccountAbsentCode, consensus.PQWalletNativeAccountAbsentLog)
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
	endpoint, endpointErr := parseWholeRPCURL(*rpc)
	wire, whole, err := readSignedPQWhole(*path)
	if err != nil {
		return errors.Join(endpointErr, err)
	}
	owner, err := accountaddress.Normalize(whole.Certificate.Owner)
	if err != nil {
		return errors.Join(endpointErr, fmt.Errorf("decode signed Whole owner: %w", err))
	}
	payload, err := consensus.EncodePQTransaction(consensus.PQWholeType, wire)
	if err != nil {
		return errors.Join(endpointErr, err)
	}
	observation := pqWholeAccountObservation{
		Schema: "ynx-consensus-pq-whole-account/v1", Status: "unknown", Owner: owner,
		BatchHash: consensus.SignedTransactionHash(wire), ABCITransactionHash: consensus.SignedTransactionHash(payload),
	}
	encoder := json.NewEncoder(output)
	if endpointErr != nil {
		observation.Error = endpointErr.Error()
		return errors.Join(endpointErr, encoder.Encode(observation))
	}
	snapshot, err := observeWholeOwnerAccount(endpoint, owner, hex.EncodeToString(whole.Certificate.ChainID))
	if err != nil {
		var absence *pqWholeAccountAbsence
		if errors.As(err, &absence) {
			// Retain the nonzero exit for scripts that require an account balance.
			observation.Status, observation.Absence = "absent", absence
		}
		observation.Error = err.Error()
		return errors.Join(encoder.Encode(observation), err)
	}
	observation.Status, observation.Account = "observed", snapshot
	return encoder.Encode(observation)
}

func parseWholeRPCURL(raw string) (*url.URL, error) {
	endpoint, err := url.Parse(raw)
	if err != nil || (endpoint.Scheme != "http" && endpoint.Scheme != "https") ||
		endpoint.Hostname() == "" || endpoint.User != nil || endpoint.Fragment != "" {
		return nil, errors.New("-rpc must be an HTTP or HTTPS Comet URL without credentials or a fragment")
	}
	return endpoint, nil
}

func newWholeHTTPClient(endpoint *url.URL) (*http.Client, error) {
	client, err := jsonrpcclient.DefaultHTTPClient(endpoint.String())
	if err != nil {
		return nil, fmt.Errorf("open Comet RPC client: %w", err)
	}
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	client.Transport = wholeRPCTransport{
		RoundTripper: client.Transport,
		rawQuery:     endpoint.RawQuery,
		forceQuery:   endpoint.ForceQuery,
	}
	return client, nil
}

type wholeRPCTransport struct {
	http.RoundTripper
	rawQuery   string
	forceQuery bool
}

func (transport wholeRPCTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	// Comet's JSON-RPC client builds the HTTP URL from the scheme, host and
	// path. Preserve the configured proxy selector as supplied by the caller.
	if transport.rawQuery != "" || transport.forceQuery {
		request = request.Clone(request.Context())
		request.URL.RawQuery = transport.rawQuery
		request.URL.ForceQuery = transport.forceQuery
	}
	response, err := transport.RoundTripper.RoundTrip(request)
	if err != nil || response.StatusCode == http.StatusOK {
		return response, err
	}
	defer response.Body.Close()
	statusErr := fmt.Errorf("Comet RPC HTTP failure (Status: %s)", response.Status)
	// Keep a bounded RPC error as diagnostic context for the HTTP failure.
	const limit = 16 << 10
	body, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil || len(body) > limit {
		return nil, errors.Join(statusErr, err)
	}
	var fault struct {
		Error *jsonrpctypes.RPCError `json:"error"`
	}
	if json.Unmarshal(body, &fault) == nil && fault.Error != nil {
		return nil, errors.Join(statusErr, fault.Error)
	}
	return nil, statusErr
}

func readWholeRPCIdentity(ctx context.Context, client *rpchttp.HTTP, nativeGenesis string) (consensus.PQWalletIdentityView, error) {
	identityResult, err := client.ABCIQuery(ctx, consensus.PQWalletIdentityPath, nil)
	if err != nil {
		return consensus.PQWalletIdentityView{}, fmt.Errorf("read Comet network identity: %w", err)
	}
	var identity consensus.PQWalletIdentityView
	identityResponse := identityResult.Response
	if identityResponse.Code != 0 {
		return identity, fmt.Errorf("read Comet network identity: ABCI code %d: %s", identityResponse.Code, identityResponse.Log)
	}
	if len(identityResponse.Value) > consensus.MaxPQWalletIdentityBytes {
		return identity, errors.New("Comet network identity exceeds its protocol size limit")
	}
	if err := json.Unmarshal(identityResponse.Value, &identity); err != nil {
		return identity, fmt.Errorf("decode Comet network identity: %w", err)
	}
	if err := consensus.ValidatePQWalletIdentityView(identity, identityResponse.Height); err != nil {
		return identity, fmt.Errorf("validate Comet network identity: %w", err)
	}
	if identity.NativeGenesisHash != nativeGenesis {
		return identity, errors.New("Comet identity does not match the signed Whole's original native genesis")
	}
	return identity, nil
}

func observeWholeOwnerAccount(endpoint *url.URL, owner, nativeGenesis string) (*pqWholeAccountSnapshot, error) {
	httpClient, err := newWholeHTTPClient(endpoint)
	if err != nil {
		return nil, err
	}
	client, err := rpchttp.NewWithClient(endpoint.String(), "/websocket", httpClient)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	result, err := client.ABCIQuery(ctx, consensus.PQWalletNativeAccountPath+owner, nil)
	if err != nil {
		return nil, fmt.Errorf("read original Whole owner account snapshot: %w", err)
	}
	response := result.Response
	absent := response.Code == consensus.PQWalletNativeAccountAbsentCode &&
		response.Log == consensus.PQWalletNativeAccountAbsentLog && response.Codespace == ""
	if response.Code != 0 && !absent {
		return nil, fmt.Errorf("read original Whole owner account snapshot: ABCI code %d: %s", response.Code, response.Log)
	}
	if len(response.Value) > consensus.MaxPQWalletNativeAccountBytes {
		return nil, errors.New("original Whole owner account snapshot exceeds its protocol size limit")
	}
	var account consensus.PQWalletNativeAccountView
	if err := json.Unmarshal(response.Value, &account); err != nil {
		return nil, fmt.Errorf("decode original Whole owner account snapshot: %w", err)
	}
	if err := consensus.ValidatePQWalletIdentityView(account.Identity, response.Height); err != nil {
		return nil, fmt.Errorf("validate original Whole owner account snapshot identity: %w", err)
	}
	if account.Identity.NativeGenesisHash != nativeGenesis {
		return nil, errors.New("account snapshot identity does not match the signed Whole's original native genesis")
	}
	if string(response.Key) != owner || account.Owner != owner {
		return nil, errors.New("account query did not return the original Whole owner and a committed snapshot")
	}
	if account.Absent != absent {
		return nil, errors.New("account status differs from the Comet ABCI response")
	}
	if absent {
		if account.Balance != nil || account.Nonce != nil || response.ProofOps != nil {
			return nil, errors.New("absent account response contains account values or proof")
		}
		return nil, &pqWholeAccountAbsence{Height: response.Height, AppHash: account.Identity.CurrentStateAppHash}
	}
	if account.Balance == nil || *account.Balance < 0 || account.Nonce == nil {
		return nil, errors.New("account query did not return the original Whole owner and a committed snapshot")
	}
	return &pqWholeAccountSnapshot{Height: response.Height, AppHash: account.Identity.CurrentStateAppHash,
		Balance: *account.Balance, Nonce: *account.Nonce}, nil
}
