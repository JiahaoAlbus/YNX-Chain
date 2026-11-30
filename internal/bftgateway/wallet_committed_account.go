package bftgateway

import (
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"

	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
)

// This reads one configured node's committed account view. The caller supplies
// independent genesis and migration pins for comparison with the observation.
func (g *Gateway) handleWalletCommittedAccount(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	owner := r.PathValue("address")
	pins, err := url.ParseQuery(r.URL.RawQuery)
	if !consensus.IsNativeAddress(owner) || err != nil || len(pins) != 3 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "canonical account and three independent network pins are required"})
		return
	}
	for _, key := range []string{"nativeGenesisHash", "cometGenesisSHA256", "migrationStateHash"} {
		value := pins.Get(key)
		digest, err := hex.DecodeString(value)
		if len(pins[key]) != 1 || err != nil || len(digest) != 32 || hex.EncodeToString(digest) != value {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid network pin: " + key})
			return
		}
	}
	view, err := g.walletCommittedAccount(r.Context(), owner, pins)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, view)
}

type walletAccountHeadAdvanced struct{ height int64 }

func (e *walletAccountHeadAdvanced) Error() string {
	return fmt.Sprintf("committed account snapshot advanced to height %d during the read", e.height)
}

func (g *Gateway) walletCommittedAccount(ctx context.Context, owner string, pins url.Values) (consensus.PQWalletNativeAccountView, error) {
	if budget := g.client.httpClient.Timeout; budget > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, budget)
		defer cancel()
	}
	view, err := g.readWalletCommittedAccount(ctx, owner, pins, 1)
	var advanced *walletAccountHeadAdvanced
	if errors.As(err, &advanced) {
		replacement, retryErr := g.readWalletCommittedAccount(ctx, owner, pins, advanced.height)
		if retryErr != nil {
			return consensus.PQWalletNativeAccountView{}, errors.Join(err, retryErr)
		}
		return replacement, nil
	}
	return view, err
}

func (g *Gateway) readWalletCommittedAccount(ctx context.Context, owner string, pins url.Values, minHeight int64) (consensus.PQWalletNativeAccountView, error) {
	var view consensus.PQWalletNativeAccountView
	raw, err := g.identityRPCResult(ctx, "/status", nil, 64<<10)
	if err != nil {
		return view, err
	}
	var status cometStatus
	if err := json.Unmarshal(raw, &status.Result); err != nil {
		return view, err
	}
	network, sync := status.Result.NodeInfo.Network, status.Result.SyncInfo
	height, err := strconv.ParseInt(sync.LatestBlockHeight, 10, 64)
	if err != nil || height < minHeight || strconv.FormatInt(height, 10) != sync.LatestBlockHeight ||
		network != "ynx_6423-1" || sync.CatchingUp == nil || *sync.CatchingUp {
		return view, errors.New("configured Comet status has no current synchronized YNX height")
	}
	if _, err = g.walletValidatorCountAtHeight(ctx, sync.LatestBlockHeight); err != nil {
		return view, err
	}
	raw, err = g.identityRPCResult(ctx, "/abci_query", url.Values{
		"path": {strconv.Quote(consensus.PQWalletNativeAccountPath + owner)}, "height": {sync.LatestBlockHeight},
	}, 64<<10)
	if err != nil {
		return view, err
	}
	var result struct {
		Response struct {
			Code      uint32 `json:"code"`
			Log       string `json:"log"`
			Height    string `json:"height"`
			Key       []byte `json:"key"`
			Value     string `json:"value"`
			Codespace string `json:"codespace"`
		} `json:"response"`
	}
	if err := json.Unmarshal(raw, &result); err != nil {
		return view, err
	}
	response := result.Response
	absent := response.Code == consensus.PQWalletNativeAccountAbsentCode && response.Log == consensus.PQWalletNativeAccountAbsentLog
	if response.Code != 0 && !absent {
		// The application serves the current committed snapshot only. Refresh
		// the full read once when it explicitly reports a newer snapshot.
		if response.Code == consensus.PQWalletNativeAccountCurrentOnlyCode &&
			response.Log == consensus.PQWalletNativeAccountCurrentOnlyLog &&
			response.Codespace == "" && len(response.Key) == 0 && response.Value == "" {
			current, err := strconv.ParseInt(response.Height, 10, 64)
			if err == nil && current > height && strconv.FormatInt(current, 10) == response.Height {
				return view, &walletAccountHeadAdvanced{height: current}
			}
		}
		return view, fmt.Errorf("committed account query rejected with ABCI code %d", response.Code)
	}
	if response.Height != sync.LatestBlockHeight || string(response.Key) != owner {
		return view, errors.New("committed account response height or owner differs from the request")
	}
	payload, err := base64.StdEncoding.DecodeString(response.Value)
	if err != nil || len(payload) == 0 || len(payload) > consensus.MaxPQWalletNativeAccountBytes ||
		base64.StdEncoding.EncodeToString(payload) != response.Value {
		return view, errors.New("invalid bounded native account observation")
	}
	if err := strictPQJSON(payload, &view); err != nil {
		return view, err
	}
	identity := view.Identity
	if err := consensus.ValidatePQWalletIdentityView(identity, height); err != nil {
		return view, err
	}
	if identity.NativeChainID != 6423 || identity.CometChainID != network ||
		identity.NativeGenesisHash != pins.Get("nativeGenesisHash") ||
		identity.CometGenesisSHA256 != pins.Get("cometGenesisSHA256") ||
		identity.MigrationStateHash != pins.Get("migrationStateHash") {
		return view, errors.New("committed account identity differs from the expected network")
	}
	if view.Owner != owner || view.Absent != absent {
		return view, errors.New("committed account status or owner differs from the response")
	}
	if absent {
		if view.Balance != nil || view.Nonce != nil {
			return view, errors.New("absent account response contains account values")
		}
	} else if view.Balance == nil || *view.Balance < 0 || view.Nonce == nil {
		return view, errors.New("incomplete committed account observation")
	}
	return view, nil
}

func (g *Gateway) walletValidatorCountAtHeight(ctx context.Context, height string) (int, error) {
	raw, err := g.identityRPCResult(ctx, "/validators", url.Values{
		"height": {height}, "page": {"1"}, "per_page": {"100"},
	}, 64<<10)
	if err != nil {
		return 0, err
	}
	var validators struct {
		BlockHeight string            `json:"block_height"`
		Validators  []json.RawMessage `json:"validators"`
		Count       string            `json:"count"`
		Total       string            `json:"total"`
	}
	if err := json.Unmarshal(raw, &validators); err != nil {
		return 0, err
	}
	if validators.BlockHeight != height {
		return 0, errors.New("validator observation height differs from the requested height")
	}
	if len(validators.Validators) != 4 || validators.Count != "4" || validators.Total != "4" {
		return 0, fmt.Errorf("expected 4 CometBFT validators, got %d", len(validators.Validators))
	}
	return len(validators.Validators), nil
}
