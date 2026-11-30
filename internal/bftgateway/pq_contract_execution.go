package bftgateway

import (
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"

	"github.com/JiahaoAlbus/YNX-Chain/internal/buildinfo"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
)

type pqContractExecutionObservation struct {
	Version        string                             `json:"version"`
	Source         string                             `json:"source"`
	GatewayBuild   buildinfo.Info                     `json:"gatewayBuild"`
	CometNodeID    string                             `json:"cometNodeId"`
	Identity       consensus.PQWalletIdentityView     `json:"identity"`
	ExecutionState consensus.PQContractExecutionState `json:"executionState"`
}

// PQContractObserverPins come from local operator configuration for the
// controlled Testnet observer. HTTP callers do not supply its trust inputs.
type PQContractObserverPins struct {
	CometNodeID        string
	NativeGenesisHash  string
	CometGenesisSHA256 string
	MigrationStateHash string
}

func (p PQContractObserverPins) valid() bool {
	node, err := hex.DecodeString(p.CometNodeID)
	return err == nil && len(node) == 20 && hex.EncodeToString(node) == p.CometNodeID &&
		p.CometNodeID != "0000000000000000000000000000000000000000" &&
		identityHash(p.NativeGenesisHash) && identityHash(p.CometGenesisSHA256) && identityHash(p.MigrationStateHash)
}

func (g *Gateway) handlePQContractExecutionState(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if g.pqContractObserverPins == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "operator PQ contract observation is not configured"})
		return
	}
	target := r.PathValue("address")
	query, err := url.ParseQuery(r.URL.RawQuery)
	height, heightErr := identityHeight(query.Get("height"))
	if err != nil || heightErr != nil || height == 0 || len(query) != 1 || len(query["height"]) != 1 ||
		!consensus.IsNativeAddress(target) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "canonical contract target and one explicit committed height are required"})
		return
	}
	ctx := r.Context()
	if budget := g.client.httpClient.Timeout; budget > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, budget)
		defer cancel()
	}
	view, err := g.pqContractExecutionState(ctx, target, height, *g.pqContractObserverPins)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (g *Gateway) pqContractExecutionState(ctx context.Context, target string, height int64, pins PQContractObserverPins) (pqContractExecutionObservation, error) {
	var view pqContractExecutionObservation
	raw, err := g.identityRPCResult(ctx, "/status", nil, 64<<10)
	if err != nil {
		return view, err
	}
	var status struct {
		NodeInfo struct {
			ID      string `json:"id"`
			Network string `json:"network"`
		} `json:"node_info"`
		SyncInfo struct {
			Height     string `json:"latest_block_height"`
			CatchingUp *bool  `json:"catching_up"`
		} `json:"sync_info"`
	}
	heightText := strconv.FormatInt(height, 10)
	if err := json.Unmarshal(raw, &status); err != nil || status.NodeInfo.ID != pins.CometNodeID ||
		status.NodeInfo.Network != "ynx_6423-1" || status.SyncInfo.Height != heightText ||
		status.SyncInfo.CatchingUp == nil || *status.SyncInfo.CatchingUp {
		return view, errors.New("configured Comet node or synchronized height differs from the requested snapshot")
	}
	if _, err := g.walletValidatorCountAtHeight(ctx, heightText); err != nil {
		return view, err
	}
	var identity consensus.PQWalletIdentityView
	if err := g.readPQContractExecutionABCI(ctx, consensus.PQWalletIdentityPath, heightText, "", &identity); err != nil {
		return view, err
	}
	if err := consensus.ValidatePQWalletIdentityView(identity, height); err != nil ||
		identity.NativeChainID != 6423 || identity.CometChainID != status.NodeInfo.Network ||
		identity.NativeGenesisHash != pins.NativeGenesisHash ||
		identity.CometGenesisSHA256 != pins.CometGenesisSHA256 ||
		identity.MigrationStateHash != pins.MigrationStateHash ||
		(g.migrationHeight != 0 && identity.MigrationHeight != g.migrationHeight) {
		return view, errors.New("committed application identity differs from the requested network")
	}
	var state consensus.PQContractExecutionState
	if err := g.readPQContractExecutionABCI(ctx, consensus.PQContractExecutionStatePath+target, heightText, target, &state); err != nil {
		return view, err
	}
	if state.Height != height || state.Target != target || state.AppHash != identity.CurrentStateAppHash ||
		state.NativeGenesisHash != identity.NativeGenesisHash || state.Name == "" || len(state.Name) > 128 ||
		!identityHash(state.SourceHash) || !identityHash(state.DeployedBytecodeHash) ||
		!identityHash(state.CompilerConfigHash) || !identityHash(state.ExpectedStorageCommitment) {
		return view, errors.New("PQ contract execution state differs from the committed identity or target")
	}
	return pqContractExecutionObservation{
		Version: "ynx-pq-contract-execution-observation-v1", Source: "configured-comet-rpc",
		GatewayBuild: g.build, CometNodeID: status.NodeInfo.ID, Identity: identity, ExecutionState: state,
	}, nil
}

func (g *Gateway) readPQContractExecutionABCI(ctx context.Context, path, height, key string, out any) error {
	raw, err := g.identityRPCResult(ctx, "/abci_query", url.Values{
		"path": {strconv.Quote(path)}, "height": {height},
	}, 64<<10)
	if err != nil {
		return err
	}
	var result struct {
		Response struct {
			Code        uint32          `json:"code"`
			Height      string          `json:"height"`
			Key         []byte          `json:"key"`
			Value       string          `json:"value"`
			ProofOps    json.RawMessage `json:"proofOps"`
			LegacyProof json.RawMessage `json:"proof_ops"`
			Codespace   string          `json:"codespace"`
		} `json:"response"`
	}
	if err := json.Unmarshal(raw, &result); err != nil {
		return err
	}
	response := result.Response
	if response.Code != 0 || response.Height != height || string(response.Key) != key || response.Codespace != "" ||
		(len(response.ProofOps) != 0 && string(response.ProofOps) != "null") ||
		(len(response.LegacyProof) != 0 && string(response.LegacyProof) != "null") {
		return errors.New("configured application refused or changed the requested committed read")
	}
	payload, err := base64.StdEncoding.DecodeString(response.Value)
	if err != nil || len(payload) == 0 || len(payload) > consensus.MaxPQWalletIdentityBytes ||
		base64.StdEncoding.EncodeToString(payload) != response.Value {
		return errors.New("invalid bounded PQ contract observation")
	}
	return strictPQJSON(payload, out)
}
