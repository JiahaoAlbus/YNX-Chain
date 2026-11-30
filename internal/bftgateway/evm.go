package bftgateway

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"math/big"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ethnative"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
	cmttypes "github.com/cometbft/cometbft/types"
	"golang.org/x/crypto/sha3"
)

const (
	maxEVMLogBlockRange        = uint64(1000)
	maxEVMFeeHistoryBlockCount = uint64(1024)
	evmFeeHistoryUnavailable   = -32004
)

var (
	evmAddressPattern = regexp.MustCompile(`^0x[0-9a-f]{40}\z`)
	evmTopicPattern   = regexp.MustCompile(`^0x[0-9a-f]{64}\z`)
	evmWordPattern    = regexp.MustCompile(`^0x[0-9a-f]{64}\z`)
)

func evmFeeSuggestionResult(method string, raw json.RawMessage) (string, error) {
	if len(raw) > 0 {
		trimmed := bytes.TrimSpace(raw)
		if len(trimmed) == 0 || trimmed[0] != '[' {
			return "", errors.New("JSON-RPC params must be an array")
		}
		var params []json.RawMessage
		if err := json.Unmarshal(trimmed, &params); err != nil {
			return "", errors.New("JSON-RPC params must be an array")
		}
		if len(params) != 0 {
			return "", fmt.Errorf("%s does not accept parameters", method)
		}
	}
	switch method {
	case "eth_gasPrice":
		return ethnative.Quantity(big.NewInt(ethnative.GasPriceWei)), nil
	case "eth_maxPriorityFeePerGas":
		return hexEVMQuantity(consensus.EthereumMinimumGasPrice), nil
	default:
		return "", errors.New("unsupported EVM fee suggestion method")
	}
}

func (g *Gateway) evmFeeHistory(ctx context.Context, raw json.RawMessage) (any, int, error) {
	var params []json.RawMessage
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, -32602, errors.New("JSON-RPC params must be an array")
	}
	if len(params) != 2 && len(params) != 3 {
		return nil, -32602, errors.New("eth_feeHistory requires block count, newest block, and optional reward percentiles")
	}
	blockCount, err := parseCanonicalEVMQuantity(params[0], "fee history block count")
	if err != nil {
		return nil, -32602, err
	}
	if blockCount == 0 || blockCount > maxEVMFeeHistoryBlockCount {
		return nil, -32602, fmt.Errorf("fee history block count must be between 1 and %d", maxEVMFeeHistoryBlockCount)
	}
	rewardRequested := false
	if len(params) == 3 {
		trimmed := bytes.TrimSpace(params[2])
		if len(trimmed) == 0 || trimmed[0] != '[' {
			return nil, -32602, errors.New("reward percentiles must be an array")
		}
		var percentiles []float64
		if err := json.Unmarshal(trimmed, &percentiles); err != nil {
			return nil, -32602, errors.New("reward percentiles must be an array of numbers")
		}
		if len(percentiles) != 0 {
			return nil, -32602, errors.New("reward percentile history is unavailable for the bounded zero-base-fee compatibility profile")
		}
		rewardRequested = true
	}
	status, err := g.status(ctx)
	if err != nil {
		return nil, -32603, err
	}
	newest, found, err := parseCommittedBlockLookupTag(params[1], status.EarliestBlockHeight, status.Height)
	if err != nil {
		return nil, -32602, err
	}
	if !found {
		return nil, evmFeeHistoryUnavailable, errors.New("fee history requires a retained committed block")
	}
	availableBlocks := newest - status.EarliestBlockHeight + 1
	if blockCount > availableBlocks {
		blockCount = availableBlocks
	}
	oldest := newest - blockCount + 1
	baseFees := make([]string, int(blockCount)+1)
	gasRatios := make([]float64, int(blockCount))
	var rewards [][]string
	if rewardRequested {
		rewards = make([][]string, int(blockCount))
	}
	for offset := uint64(0); offset < blockCount; offset++ {
		height := oldest + offset
		evidence, err := g.blockAtHeight(ctx, height)
		if err != nil {
			return nil, -32603, err
		}
		if evidence.AppHash == "" || !blockHashPattern.MatchString(evidence.AppHash) {
			return nil, -32603, errors.New("fee history block is missing a valid AppHash")
		}
		if len(evidence.RawTransactions) > 0 && (evidence.DataHash == "" || !blockHashPattern.MatchString(evidence.DataHash)) {
			return nil, -32603, errors.New("fee history transaction block is missing a valid data hash")
		}
		if height == status.Height && evidence.Block.Hash != status.LatestBlockHash {
			return nil, -32603, errors.New("fee history latest block evidence differs from status")
		}
		if height == status.EarliestBlockHeight && evidence.Block.Hash != status.EarliestBlockHash {
			return nil, -32603, errors.New("fee history earliest block evidence differs from status")
		}
		gasUsed, err := g.committedBlockGas(ctx, height, len(evidence.RawTransactions))
		if err != nil {
			return nil, -32603, err
		}
		gasLimit, hasGasLimit, err := g.committedBlockGasLimit(ctx, height)
		if err != nil {
			return nil, -32603, err
		}
		if !hasGasLimit {
			return nil, evmFeeHistoryUnavailable, errors.New("fee history is unavailable because committed consensus block max_gas is not positive")
		}
		if gasUsed > gasLimit {
			return nil, -32603, errors.New("committed block gas used exceeds consensus max_gas")
		}
		baseFees[int(offset)] = hexEVMQuantity(consensus.EthereumCompatibilityBaseFeePerGas)
		gasRatios[int(offset)] = float64(gasUsed) / float64(gasLimit)
		if rewardRequested {
			rewards[int(offset)] = []string{}
		}
	}
	baseFees[len(baseFees)-1] = hexEVMQuantity(consensus.EthereumCompatibilityBaseFeePerGas)
	result := map[string]any{
		"oldestBlock":   hexEVMQuantity(oldest),
		"baseFeePerGas": baseFees,
		"gasUsedRatio":  gasRatios,
	}
	if rewardRequested {
		result["reward"] = rewards
	}
	return result, 0, nil
}

func (g *Gateway) evmCommittedResult(ctx context.Context, method string, raw json.RawMessage) (any, error) {
	var params []json.RawMessage
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &params); err != nil {
			return nil, errors.New("JSON-RPC params must be an array")
		}
	}
	switch method {
	case "eth_getTransactionByHash", "eth_getTransactionReceipt":
		if len(params) != 1 {
			return nil, errors.New("exactly one transaction hash is required")
		}
		var hash string
		if err := json.Unmarshal(params[0], &hash); err != nil || !transactionHashPattern.MatchString(hash) {
			return nil, errors.New("canonical lowercase transaction hash is required")
		}
		if g.migrationHeight != 0 {
			original, found, err := g.importedEVMTransaction(ctx, hash, method == "eth_getTransactionReceipt")
			if err != nil {
				return nil, err
			}
			if found {
				return original, nil
			}
		}
		upstream, tx, found, err := g.committedTransaction(ctx, hash)
		if err != nil || !found {
			return nil, err
		}
		if isIDEFeeProjection(tx.Type) {
			if gas, err := parseCometGas(upstream.TxResult.GasUsed); err != nil || gas != 1 || upstream.TxResult.Code != 0 {
				return nil, errors.New("IDE original transaction result has invalid execution gas")
			}
			if err := g.validateIDEFeeProjection(ctx, tx, upstream.Index, upstream.Tx); err != nil {
				return nil, err
			}
		}
		if method == "eth_getTransactionByHash" {
			return evmCommittedTransaction(tx, upstream.Index, upstream.Tx), nil
		}
		gasUsed, err := parseCometGas(upstream.TxResult.GasUsed)
		if err != nil {
			return nil, err
		}
		cumulativeGasUsed, err := g.committedCumulativeGas(ctx, tx.BlockNum, upstream.Index, gasUsed)
		if err != nil {
			return nil, err
		}
		if tx.Type == consensus.PQEthereumValueType {
			_, intent, err := consensus.DecodePQEthereumValueTransaction(upstream.Tx)
			if err != nil {
				return nil, err
			}
			return pqEthereumEVMReceipt(tx, upstream.Index, gasUsed, cumulativeGasUsed, upstream.Tx, intent), nil
		}
		var ideReceipt consensus.BFTEVMReceipt
		if err := g.queryABCIJSON(ctx, "/evm/receipts/"+hash, &ideReceipt); err == nil {
			if err := consensus.ValidateBFTEVMReceipt(ideReceipt); err != nil {
				return nil, fmt.Errorf("ABCI EVM receipt evidence is invalid: %w", err)
			}
			if ideReceipt.TxHash != hash || uint64(ideReceipt.BlockHeight) != tx.BlockNum || ideReceipt.From != tx.From || ideReceipt.To != tx.To || ideReceipt.Action != tx.Type {
				return nil, errors.New("ABCI IDE receipt does not match CometBFT transaction evidence")
			}
			logs, err := g.evmReceiptLogs(ctx, ideReceipt, tx, upstream.Index)
			if err != nil {
				return nil, err
			}
			receipt := evmIDEReceipt(tx, upstream.Index, gasUsed, cumulativeGasUsed, ideReceipt, logs, upstream.Tx)
			if receipt == nil {
				return nil, errors.New("native transfer gas evidence does not match its execution profile")
			}
			return receipt, nil
		} else if err.Error() != "EVM receipt not found" {
			return nil, err
		}
		if isIDEFeeProjection(tx.Type) {
			return nil, errors.New("IDE original execution receipt unavailable")
		}
		receipt := evmCommittedReceipt(tx, upstream.Index, gasUsed, cumulativeGasUsed, upstream.Tx)
		if receipt == nil {
			return nil, errors.New("native transfer gas evidence does not match its execution profile")
		}
		return receipt, nil
	case "eth_getLogs":
		filter, err := g.committedLogFilter(ctx, params)
		if err != nil {
			return nil, err
		}
		return g.evmCommittedLogs(ctx, filter)
	default:
		return nil, errors.New("unsupported committed EVM method")
	}
}

func (g *Gateway) evmCommittedAccountResult(ctx context.Context, method string, raw json.RawMessage) (any, error) {
	var params []json.RawMessage
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, errors.New("JSON-RPC params must be an array")
	}
	if len(params) < 1 || len(params) > 2 {
		return nil, fmt.Errorf("%s requires an address and optional block tag", method)
	}
	var address string
	if err := json.Unmarshal(params[0], &address); err != nil || !isCanonicalEVMAddress(address) {
		return nil, errors.New("canonical lowercase EVM account address is required")
	}
	tag := json.RawMessage(`"latest"`)
	if len(params) == 2 {
		tag = params[1]
	}
	var tagName string
	if err := json.Unmarshal(tag, &tagName); err != nil {
		return nil, errors.New("block tag must be a string")
	}
	if budget := g.client.httpClient.Timeout; tagName == "latest" && budget > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, budget)
		defer cancel()
	}
	status, err := g.evmAccountStatus(ctx)
	if err != nil {
		return nil, err
	}
	height, err := parseCommittedBlockTag(tag, status.EarliestBlockHeight, status.Height)
	if err != nil {
		return nil, err
	}
	if height != status.Height {
		return nil, errors.New("historical account state is not available from the current CometBFT gateway")
	}
	account, found, err := g.evmAccountAtHeight(ctx, address, height)
	var advanced *evmSnapshotAdvanced
	if tagName == "latest" && ctx.Err() == nil && errors.As(err, &advanced) {
		// Select a new committed height once. The first account response was
		// outside the requested snapshot, so its values cannot be reused.
		next, statusErr := g.evmAccountStatus(ctx)
		if statusErr != nil {
			return nil, errors.Join(err, statusErr)
		}
		if next.Height < advanced.observed {
			return nil, errors.Join(err, fmt.Errorf("replacement status height %d is below observed account height %d", next.Height, advanced.observed))
		}
		freshAccount, freshFound, readErr := g.evmAccountAtHeight(ctx, address, next.Height)
		if readErr != nil {
			return nil, errors.Join(err, readErr)
		}
		account, found, err = freshAccount, freshFound, nil
	}
	if err != nil {
		return nil, err
	}
	if !found {
		return "0x0", nil
	}
	if account.Address != address || account.Balance < 0 {
		return nil, errors.New("ABCI account evidence is invalid")
	}
	switch method {
	case "eth_getBalance":
		return ethnative.Quantity(ethnative.Wei(account.Balance)), nil
	case "eth_getTransactionCount":
		return hexEVMQuantity(account.Nonce), nil
	default:
		return nil, errors.New("unsupported committed EVM account method")
	}
}

func (g *Gateway) evmCommittedContractCode(ctx context.Context, raw json.RawMessage) (any, int, error) {
	var params []json.RawMessage
	if err := json.Unmarshal(raw, &params); err != nil || len(params) < 1 || len(params) > 2 {
		return nil, -32602, errors.New("eth_getCode requires an address and optional block tag")
	}
	var address string
	if err := json.Unmarshal(params[0], &address); err != nil || !isCanonicalEVMAddress(address) {
		return nil, -32602, errors.New("canonical lowercase contract address is required")
	}
	tag := json.RawMessage(`"latest"`)
	if len(params) == 2 {
		tag = params[1]
	}
	height, code, err := g.currentCommittedHeight(ctx, tag)
	if err != nil {
		return nil, code, err
	}
	contract, found, err := g.evmContractAtHeight(ctx, address, height)
	if err != nil {
		return nil, -32603, err
	}
	if !found {
		return "0x", 0, nil
	}
	return contract.DeployedBytecode, 0, nil
}

func (g *Gateway) evmCommittedContractStorage(ctx context.Context, raw json.RawMessage) (any, int, error) {
	var params []json.RawMessage
	if err := json.Unmarshal(raw, &params); err != nil || len(params) != 3 {
		return nil, -32602, errors.New("eth_getStorageAt requires an address, storage position, and block tag")
	}
	var address string
	if err := json.Unmarshal(params[0], &address); err != nil || !isCanonicalEVMAddress(address) {
		return nil, -32602, errors.New("canonical lowercase contract address is required")
	}
	position, err := parseCanonicalEVMStoragePosition(params[1])
	if err != nil {
		return nil, -32602, err
	}
	height, code, err := g.currentCommittedHeight(ctx, params[2])
	if err != nil {
		return nil, code, err
	}
	contract, found, err := g.evmContractAtHeight(ctx, address, height)
	if err != nil {
		return nil, -32603, err
	}
	if !found || contract.RuntimeStorage == nil {
		return "0x" + strings.Repeat("0", 64), 0, nil
	}
	value, found := contract.RuntimeStorage[position]
	if !found {
		return "0x" + strings.Repeat("0", 64), 0, nil
	}
	if !evmWordPattern.MatchString(value) {
		return nil, -32603, errors.New("ABCI bounded contract storage evidence is invalid")
	}
	return value, 0, nil
}

func (g *Gateway) evmCommittedContractCall(ctx context.Context, method string, raw json.RawMessage) (any, int, error) {
	var params []json.RawMessage
	if err := json.Unmarshal(raw, &params); err != nil || len(params) < 1 || len(params) > 2 {
		return nil, -32602, fmt.Errorf("%s requires a call object and optional block tag", method)
	}
	if method == "eth_estimateGas" {
		result, code, handled, err := g.evmEstimateOriginalNativeTransfer(ctx, params)
		if handled {
			return result, code, err
		}
	}
	tag := json.RawMessage(`"latest"`)
	if len(params) == 2 {
		tag = params[1]
	}
	height, code, err := g.currentCommittedHeight(ctx, tag)
	if err != nil {
		return nil, code, err
	}
	address, calldata, err := parseBoundedEVMCallObject(params[0])
	if err != nil {
		return nil, -32602, err
	}
	contract, found, err := g.evmContractAtHeight(ctx, address, height)
	if err != nil {
		return nil, -32603, err
	}
	if !found {
		return nil, -32000, errors.New("committed bounded contract not found")
	}
	var callFields map[string]json.RawMessage
	if err := json.Unmarshal(params[0], &callFields); err != nil {
		return nil, -32602, err
	}
	caller, hasCaller, err := optionalEVMStringField(callFields, "from")
	if err != nil {
		return nil, -32602, err
	}
	queryPath := "/ide/call/" + address + "/" + calldata
	if hasCaller {
		queryPath = "/ide/call-as/" + address + "/" + caller + "/" + calldata
	}
	var result struct {
		Address         string `json:"address"`
		Caller          string `json:"caller,omitempty"`
		EncodedResult   string `json:"encodedResult"`
		OpcodeStepCount int    `json:"opcodeStepCount"`
		RuntimeMode     string `json:"runtimeMode"`
		SourceAnchor    string `json:"sourceAnchor,omitempty"`
	}
	if err := g.evmCallAtHeight(ctx, queryPath, height, &result); err != nil {
		if errors.Is(err, errEVMCallHeightMismatch) {
			return nil, -32603, err
		}
		return nil, -32000, err
	}
	if result.Address != address || result.Caller != caller || result.SourceAnchor != contract.SourceAnchor || result.RuntimeMode != chain.BoundedContractRuntimeMode || !isCanonicalEVMData(result.EncodedResult, 0, 64<<10) || result.OpcodeStepCount <= 0 {
		return nil, -32603, errors.New("ABCI bounded contract call evidence is invalid")
	}
	if method == "eth_estimateGas" {
		return "0x1", 0, nil
	}
	return result.EncodedResult, 0, nil
}

// evmEstimateValueTransfer quotes only the bounded simple value profile. It
// does not sign a transaction or grant account authorization; execution still
// checks the current policy, nonce, balance and the original signed payload.
func (g *Gateway) evmEstimateValueTransfer(ctx context.Context, params []json.RawMessage) (any, int, bool, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(params[0], &fields); err != nil || fields == nil {
		return nil, -32602, true, errors.New("transaction must be an object")
	}
	for _, name := range []string{"data", "input"} {
		if raw, ok := fields[name]; ok {
			var value string
			if json.Unmarshal(raw, &value) != nil {
				return nil, -32602, true, fmt.Errorf("%s must be a string", name)
			}
			if value != "0x" {
				return nil, 0, false, nil // retain the existing bounded contract path
			}
		}
	}
	allowed := map[string]bool{"from": true, "to": true, "value": true, "gas": true, "gasPrice": true, "maxFeePerGas": true, "maxPriorityFeePerGas": true, "nonce": true, "chainId": true, "type": true, "data": true, "input": true, "accessList": true}
	for name := range fields {
		if !allowed[name] {
			return nil, -32602, true, fmt.Errorf("unsupported value-transfer field %q", name)
		}
	}
	if list, ok := fields["accessList"]; ok {
		var entries []json.RawMessage
		if err := json.Unmarshal(list, &entries); err != nil || entries == nil || len(entries) != 0 {
			return nil, -32602, true, errors.New("only an empty access list is supported")
		}
	}
	to, err := requiredEVMStringField(fields, "to")
	if err != nil || !isCanonicalEVMAddress(to) {
		return nil, -32602, true, errors.New("canonical lowercase recipient is required")
	}
	from, hasFrom, err := optionalEVMStringField(fields, "from")
	if err != nil || (hasFrom && !isCanonicalEVMAddress(from)) || (hasFrom && from == to) {
		return nil, -32602, true, errors.New("sender must be a distinct canonical lowercase address")
	}
	if !hasFrom {
		from = "0x0000000000000000000000000000000000000001"
		if from == to {
			from = "0x0000000000000000000000000000000000000002"
		}
	}
	quantity := func(name string, fallback uint64) (uint64, error) {
		if value, ok := fields[name]; ok {
			return parseCanonicalEVMQuantity(value, name)
		}
		return fallback, nil
	}
	chainID, err := quantity("chainId", 6423)
	if err != nil || chainID != 6423 {
		return nil, -32602, true, errors.New("chainId must match the configured chain")
	}
	defaultType := uint64(0)
	if _, ok := fields["accessList"]; ok {
		defaultType = 1
	}
	if _, ok := fields["maxFeePerGas"]; ok {
		defaultType = 2
	}
	if _, ok := fields["maxPriorityFeePerGas"]; ok {
		defaultType = 2
	}
	txType, err := quantity("type", defaultType)
	if err != nil || txType > 2 {
		return nil, -32602, true, errors.New("unsupported transaction type")
	}
	gas, err := quantity("gas", consensus.EthereumTransferGasLimit)
	if err != nil || gas != consensus.EthereumTransferGasLimit {
		return nil, -32602, true, errors.New("value transfer gas must be exactly 21000")
	}
	value, err := quantity("value", 0)
	if err != nil {
		return nil, -32602, true, err
	}
	intent := ynxauth.EthereumValueIntent{Profile: ynxauth.EthereumABCIIntegerGasProfile, ChainID: make([]byte, 32), NativeChainID: chainID, Owner: from, To: to, TxType: uint32(txType), Value: value, GasLimit: gas}
	if txType == 2 {
		if _, ok := fields["gasPrice"]; ok {
			return nil, -32602, true, errors.New("dynamic fee transaction cannot include gasPrice")
		}
		intent.MaxPriorityFeePerGas, err = quantity("maxPriorityFeePerGas", consensus.EthereumMinimumGasPrice)
		if err == nil {
			intent.MaxFeePerGas, err = quantity("maxFeePerGas", intent.MaxPriorityFeePerGas)
		}
	} else {
		if _, ok := fields["maxFeePerGas"]; ok {
			return nil, -32602, true, errors.New("legacy transaction cannot include dynamic fee fields")
		}
		if _, ok := fields["maxPriorityFeePerGas"]; ok {
			return nil, -32602, true, errors.New("legacy transaction cannot include dynamic fee fields")
		}
		intent.GasPrice, err = quantity("gasPrice", consensus.EthereumMinimumGasPrice)
	}
	if err != nil {
		return nil, -32602, true, err
	}
	if err = intent.Validate(); err != nil {
		return nil, -32602, true, err
	}
	var nonce uint64
	rawNonce, hasNonce := fields["nonce"]
	if hasNonce {
		nonce, err = parseCanonicalEVMQuantity(rawNonce, "nonce")
		if err != nil || nonce == math.MaxUint64 {
			return nil, -32602, true, errors.New("nonce is malformed or exhausted")
		}
	}
	status, err := g.status(ctx)
	if err != nil {
		return nil, -32603, true, err
	}
	tag := json.RawMessage(`"latest"`)
	if len(params) == 2 {
		tag = params[1]
	}
	height, err := parseCommittedBlockTag(tag, status.EarliestBlockHeight, status.Height)
	if err != nil || height != status.Height {
		return nil, -32602, true, errors.New("gas quote requires the current committed block")
	}
	if hasFrom {
		var account chain.ConsensusAccount
		accountHeight, err := g.queryPQWalletJSON(ctx, "/accounts/"+from, &account)
		if err != nil {
			return nil, -32000, true, err
		}
		if accountHeight < 0 || uint64(accountHeight) != height {
			return nil, -32603, true, errors.New("account snapshot height differs from quoted block")
		}
		if account.Address != from || account.Balance < 0 {
			return nil, -32603, true, errors.New("ABCI account evidence is invalid")
		}
		if account.Nonce == math.MaxUint64 || (hasNonce && nonce != account.Nonce) {
			return nil, -32000, true, errors.New("nonce differs from current account or is exhausted")
		}
		price := intent.GasPrice
		if txType == 2 {
			price = intent.MaxFeePerGas
		}
		if uint64(account.Balance) < value+gas*price {
			return nil, -32000, true, errors.New("insufficient balance for value and maximum fee")
		}
	}
	return hexEVMQuantity(gas), 0, true, nil
}

func (g *Gateway) requireCurrentCommittedTag(ctx context.Context, raw json.RawMessage) (int, error) {
	_, code, err := g.currentCommittedHeight(ctx, raw)
	return code, err
}

func (g *Gateway) currentCommittedHeight(ctx context.Context, raw json.RawMessage) (uint64, int, error) {
	status, err := g.evmAccountStatus(ctx)
	if err != nil {
		return 0, -32603, err
	}
	height, err := parseCommittedBlockTag(raw, status.EarliestBlockHeight, status.Height)
	if err != nil {
		return 0, -32602, err
	}
	if height != status.Height {
		return 0, -32602, errors.New("historical contract state is not available from the current CometBFT gateway")
	}
	return height, 0, nil
}

func (g *Gateway) committedContract(ctx context.Context, address string) (consensus.BFTContract, bool, error) {
	var contract consensus.BFTContract
	if err := g.queryABCIJSON(ctx, "/ide/contracts/"+address, &contract); err != nil {
		if err.Error() == "IDE contract not found" {
			return consensus.BFTContract{}, false, nil
		}
		return consensus.BFTContract{}, false, err
	}
	if err := validateCommittedContract(contract, address); err != nil {
		return consensus.BFTContract{}, false, err
	}
	return contract, true, nil
}

func validateCommittedContract(contract consensus.BFTContract, address string) error {
	if contract.Address != address || contract.RuntimeMode != chain.BoundedContractRuntimeMode || contract.BlockHeight <= 0 || contract.LastUpdatedHeight < contract.BlockHeight || !transactionHashPattern.MatchString(contract.TxHash) {
		return errors.New("ABCI bounded contract evidence is invalid")
	}
	bytecodeHash, err := chain.ValidateBoundedPinnedIdentity(contract.Name, contract.SourceHash, contract.DeployedBytecode)
	if err != nil || bytecodeHash != contract.DeployedBytecodeHash || !isCanonicalEVMData(contract.DeployedBytecode, 1, 12<<10) {
		return errors.New("ABCI bounded contract artifact identity is invalid")
	}
	for slot, value := range contract.RuntimeStorage {
		if !evmWordPattern.MatchString(slot) || !evmWordPattern.MatchString(value) {
			return errors.New("ABCI bounded contract storage evidence is invalid")
		}
	}
	return nil
}

func parseCanonicalEVMStoragePosition(raw json.RawMessage) (string, error) {
	var position string
	if err := json.Unmarshal(raw, &position); err != nil {
		return "", errors.New("canonical lowercase storage position is required")
	}
	if position == "0x0" {
		return "0x" + strings.Repeat("0", 64), nil
	}
	if len(position) < 3 || len(position) > 66 || !strings.HasPrefix(position, "0x") || position[2] == '0' {
		return "", errors.New("canonical lowercase storage position is required")
	}
	for _, value := range position[2:] {
		if (value < '0' || value > '9') && (value < 'a' || value > 'f') {
			return "", errors.New("canonical lowercase storage position is required")
		}
	}
	return "0x" + strings.Repeat("0", 64-len(position[2:])) + position[2:], nil
}

func parseBoundedEVMCallObject(raw json.RawMessage) (string, string, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil || fields == nil {
		return "", "", errors.New("call parameter must be an object")
	}
	allowed := map[string]bool{"to": true, "data": true, "input": true, "from": true, "gas": true, "gasPrice": true, "maxFeePerGas": true, "maxPriorityFeePerGas": true, "value": true}
	for field := range fields {
		if !allowed[field] {
			return "", "", fmt.Errorf("unsupported bounded call field %q", field)
		}
	}
	address, err := requiredEVMStringField(fields, "to")
	if err != nil || !isCanonicalEVMAddress(address) {
		return "", "", errors.New("canonical lowercase call target is required")
	}
	data, hasData, err := optionalEVMStringField(fields, "data")
	if err != nil {
		return "", "", err
	}
	input, hasInput, err := optionalEVMStringField(fields, "input")
	if err != nil {
		return "", "", err
	}
	if !hasData && !hasInput {
		return "", "", errors.New("bounded call data or input is required")
	}
	if hasData && hasInput && data != input {
		return "", "", errors.New("call data and input differ")
	}
	calldata := data
	if !hasData {
		calldata = input
	}
	if !isCanonicalEVMData(calldata, 4, 4096) {
		return "", "", errors.New("bounded call data must be canonical lowercase hexadecimal with at least a four-byte selector")
	}
	if from, ok, err := optionalEVMStringField(fields, "from"); err != nil || (ok && !isCanonicalEVMAddress(from)) {
		return "", "", errors.New("call from must be a canonical lowercase EVM address")
	}
	for _, field := range []string{"gas", "gasPrice", "maxFeePerGas", "maxPriorityFeePerGas"} {
		if value, ok, err := optionalEVMStringField(fields, field); err != nil || (ok && !isCanonicalEVMQuantity(value)) {
			return "", "", fmt.Errorf("call %s must be a canonical hexadecimal quantity", field)
		}
	}
	if value, ok, err := optionalEVMStringField(fields, "value"); err != nil || (ok && value != "0x0") {
		return "", "", errors.New("bounded static calls do not support non-zero value")
	}
	return address, calldata, nil
}

func requiredEVMStringField(fields map[string]json.RawMessage, name string) (string, error) {
	value, ok, err := optionalEVMStringField(fields, name)
	if err != nil {
		return "", err
	}
	if !ok || value == "" {
		return "", fmt.Errorf("call %s is required", name)
	}
	return value, nil
}

func optionalEVMStringField(fields map[string]json.RawMessage, name string) (string, bool, error) {
	raw, ok := fields[name]
	if !ok {
		return "", false, nil
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return "", true, fmt.Errorf("call %s must be a string", name)
	}
	return value, true, nil
}

func isCanonicalEVMQuantity(value string) bool {
	if value == "0x0" {
		return true
	}
	if len(value) < 3 || len(value) > 66 || !strings.HasPrefix(value, "0x") || value[2] == '0' {
		return false
	}
	for _, character := range value[2:] {
		if (character < '0' || character > '9') && (character < 'a' || character > 'f') {
			return false
		}
	}
	return true
}

func isCanonicalEVMData(value string, minBytes, maxBytes int) bool {
	digits, prefixed := strings.CutPrefix(value, "0x")
	return prefixed && isCanonicalEVMHex(digits, minBytes, maxBytes)
}

func isCanonicalEVMHex(digits string, minBytes, maxBytes int) bool {
	if len(digits)%2 != 0 {
		return false
	}
	byteLength := len(digits) / 2
	if byteLength < minBytes || byteLength > maxBytes {
		return false
	}
	for _, character := range digits {
		if (character < '0' || character > '9') && (character < 'a' || character > 'f') {
			return false
		}
	}
	return true
}

func (g *Gateway) evmSendRawTransaction(ctx context.Context, raw json.RawMessage) (any, int, error) {
	var params []json.RawMessage
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, -32602, errors.New("JSON-RPC params must be an array")
	}
	if len(params) != 1 {
		return nil, -32602, errors.New("eth_sendRawTransaction requires one signed transaction data value")
	}
	var encoded string
	if err := json.Unmarshal(params[0], &encoded); err != nil || !strings.HasPrefix(encoded, "0x") || len(encoded) <= 2 || len(encoded)%2 != 0 {
		return nil, -32602, errors.New("signed transaction data must be non-empty, 0x-prefixed, and byte-aligned")
	}
	if (len(encoded)-2)/2 > consensus.MaxSignedTransactionSize {
		return nil, -32602, errors.New("signed transaction data exceeds maximum size")
	}
	payload, err := hex.DecodeString(encoded[2:])
	if err != nil {
		return nil, -32602, errors.New("signed transaction data must be hexadecimal")
	}
	// The existing 21k value envelopes sign an integer ledger amount but the
	// standard Ethereum RPC represents quantities in wei.  The signed bytes
	// carry no version that distinguishes those meanings.  Hold this standard
	// gateway entry until a signed unit discriminator exists; do not change the
	// existing consensus decoder, original bytes, or the PQ Member endpoint.
	if tx, decodeErr := consensus.DecodeEthereumValueTransfer(payload); decodeErr == nil && tx.Verify(6423) == nil && !tx.OriginalAdapter {
		return nil, -32004, errors.New("unversioned Ethereum value transfer units are ambiguous; standard RPC submission unavailable")
	}
	result, err := g.broadcastSignedTransaction(ctx, payload)
	if err != nil {
		failure, ok := err.(*signedTransactionBroadcastError)
		if !ok || failure.Status >= http.StatusInternalServerError {
			return nil, -32603, err
		}
		return nil, -32003, err
	}
	return result.Transaction.Hash, 0, nil
}

func (g *Gateway) evmCommittedBlockResult(ctx context.Context, method string, raw json.RawMessage) (any, error) {
	var params []json.RawMessage
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, errors.New("JSON-RPC params must be an array")
	}
	if len(params) != 2 {
		return nil, fmt.Errorf("%s requires a block identifier and full-transaction boolean", method)
	}
	var full bool
	if err := json.Unmarshal(params[1], &full); err != nil {
		return nil, errors.New("full-transaction parameter must be boolean")
	}
	if method == "eth_getBlockByNumber" || method == "eth_getBlockByHash" {
		source, selected, _, err := g.importedEVMBlock(ctx, method == "eth_getBlockByHash", params[0])
		if err != nil || selected {
			if err != nil || source == nil {
				return nil, err
			}
			return projectImportedEVMBlock(*source, full)
		}
	}
	var evidence committedBlockEvidence
	switch method {
	case "eth_getBlockByNumber":
		status, err := g.status(ctx)
		if err != nil {
			return nil, err
		}
		height, found, err := parseCommittedBlockLookupTag(params[0], status.EarliestBlockHeight, status.Height)
		if err != nil || !found {
			return nil, err
		}
		evidence, err = g.blockAtHeight(ctx, height)
		if err != nil {
			return nil, err
		}
		if height == status.Height && evidence.Block.Hash != status.LatestBlockHash {
			return nil, errors.New("CometBFT latest block evidence differs from status")
		}
		if height == status.EarliestBlockHeight && evidence.Block.Hash != status.EarliestBlockHash {
			return nil, errors.New("CometBFT earliest block evidence differs from status")
		}
	case "eth_getBlockByHash":
		var hash string
		if err := json.Unmarshal(params[0], &hash); err != nil || !transactionHashPattern.MatchString(hash) {
			return nil, errors.New("canonical lowercase block hash is required")
		}
		var found bool
		var err error
		evidence, found, err = g.blockByHash(ctx, hash)
		if err != nil || !found {
			return nil, err
		}
	default:
		return nil, errors.New("unsupported committed EVM block method")
	}
	if evidence.AppHash == "" || !blockHashPattern.MatchString(evidence.AppHash) {
		return nil, errors.New("CometBFT block is missing a valid AppHash")
	}
	if len(evidence.RawTransactions) > 0 && (evidence.DataHash == "" || !blockHashPattern.MatchString(evidence.DataHash)) {
		return nil, errors.New("CometBFT transaction block is missing a valid data hash")
	}
	results, err := g.wholeBlockResults(ctx, evidence.Block.Height, len(evidence.RawTransactions))
	if err != nil {
		return nil, err
	}
	gasUsed, err := committedBlockGasFromResults(results)
	if err != nil {
		return nil, err
	}
	if full {
		var ideBlockChecked bool
		for index := range evidence.RawTransactions {
			mapped, err := mappedAtCometIndex(evidence, uint64(index))
			if err != nil {
				return nil, err
			}
			if isIDEFeeProjection(mapped.Type) {
				if !ideBlockChecked {
					if err := validateIDEFeeBlock(evidence, results); err != nil {
						return nil, err
					}
					ideBlockChecked = true
				}
				if err := validateIDEFeeAtIndex(mapped, uint32(index), evidence.RawTransactions[index], evidence, results); err != nil {
					return nil, err
				}
			}
		}
	}
	return evmCommittedBlock(evidence, full, gasUsed), nil
}

func (g *Gateway) evmCommittedBlockTransactionResult(ctx context.Context, method string, raw json.RawMessage) (any, int, error) {
	var params []json.RawMessage
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, -32602, errors.New("JSON-RPC params must be an array")
	}
	countLookup := method == "eth_getBlockTransactionCountByNumber" || method == "eth_getBlockTransactionCountByHash"
	if countLookup {
		if len(params) != 1 {
			return nil, -32602, fmt.Errorf("%s requires one block identifier", method)
		}
	} else if len(params) != 2 {
		return nil, -32602, fmt.Errorf("%s requires a block identifier and transaction index", method)
	}
	byHash := method == "eth_getBlockTransactionCountByHash" || method == "eth_getTransactionByBlockHashAndIndex"
	source, selected, code, err := g.importedEVMBlock(ctx, byHash, params[0])
	if err != nil || selected {
		if err != nil || source == nil {
			return nil, code, err
		}
		if countLookup {
			return hexEVMQuantity(uint64(len(source.Block.Transactions))), 0, nil
		}
		index, err := parseCanonicalEVMQuantity(params[1], "transaction index")
		if err != nil {
			return nil, -32602, err
		}
		if index >= uint64(len(source.Block.Transactions)) {
			return nil, 0, nil
		}
		projected, err := projectImportedEVMTransaction(source.Block.Transactions[index], index, source.MigrationHistoryAnchor)
		if err != nil {
			return nil, -32603, err
		}
		return projected, 0, nil
	}
	evidence, found, code, err := g.committedEVMBlockTransactionEvidence(ctx, byHash, params[0])
	if err != nil || !found {
		return nil, code, err
	}
	if evidence.AppHash == "" || !blockHashPattern.MatchString(evidence.AppHash) {
		return nil, -32603, errors.New("CometBFT block is missing a valid AppHash")
	}
	if len(evidence.RawTransactions) > 0 && (evidence.DataHash == "" || !blockHashPattern.MatchString(evidence.DataHash)) {
		return nil, -32603, errors.New("CometBFT transaction block is missing a valid data hash")
	}
	if countLookup {
		return hexEVMQuantity(uint64(len(evidence.RawTransactions))), 0, nil
	}
	index, err := parseCanonicalEVMQuantity(params[1], "transaction index")
	if err != nil {
		return nil, -32602, err
	}
	if index >= uint64(len(evidence.RawTransactions)) {
		return nil, 0, nil
	}
	mapped, err := mappedAtCometIndex(evidence, index)
	if err != nil {
		return nil, -32603, err
	}
	if isIDEFeeProjection(mapped.Type) {
		results, err := g.wholeBlockResults(ctx, evidence.Block.Height, len(evidence.RawTransactions))
		if err != nil {
			return nil, -32603, err
		}
		if err := validateIDEFeeBlock(evidence, results); err != nil {
			return nil, -32603, err
		}
		if err := validateIDEFeeAtIndex(mapped, uint32(index), evidence.RawTransactions[index], evidence, results); err != nil {
			return nil, -32603, err
		}
	}
	return evmCommittedTransaction(mapped, uint32(index), evidence.RawTransactions[index]), 0, nil
}

func (g *Gateway) committedEVMBlockTransactionEvidence(ctx context.Context, byHash bool, raw json.RawMessage) (committedBlockEvidence, bool, int, error) {
	if byHash {
		var hash string
		if err := json.Unmarshal(raw, &hash); err != nil || !transactionHashPattern.MatchString(hash) {
			return committedBlockEvidence{}, false, -32602, errors.New("canonical lowercase block hash is required")
		}
		evidence, found, err := g.blockByHash(ctx, hash)
		if err != nil {
			return committedBlockEvidence{}, false, -32603, err
		}
		return evidence, found, 0, nil
	}
	if err := validateCommittedBlockLookupTagSyntax(raw); err != nil {
		return committedBlockEvidence{}, false, -32602, err
	}
	status, err := g.status(ctx)
	if err != nil {
		return committedBlockEvidence{}, false, -32603, err
	}
	height, found, err := parseCommittedBlockLookupTag(raw, status.EarliestBlockHeight, status.Height)
	if err != nil {
		return committedBlockEvidence{}, false, -32602, err
	}
	if !found {
		return committedBlockEvidence{}, false, 0, nil
	}
	evidence, err := g.blockAtHeight(ctx, height)
	if err != nil {
		return committedBlockEvidence{}, false, -32603, err
	}
	if height == status.Height && evidence.Block.Hash != status.LatestBlockHash {
		return committedBlockEvidence{}, false, -32603, errors.New("CometBFT latest block evidence differs from status")
	}
	if height == status.EarliestBlockHeight && evidence.Block.Hash != status.EarliestBlockHash {
		return committedBlockEvidence{}, false, -32603, errors.New("CometBFT earliest block evidence differs from status")
	}
	return evidence, true, 0, nil
}

func parseCanonicalEVMQuantity(raw json.RawMessage, label string) (uint64, error) {
	var value string
	if err := json.Unmarshal(raw, &value); err != nil || !isCanonicalEVMQuantity(value) {
		return 0, fmt.Errorf("%s must be a canonical hexadecimal quantity", label)
	}
	parsed, err := strconv.ParseUint(value[2:], 16, 64)
	if err != nil {
		return 0, fmt.Errorf("%s exceeds uint64", label)
	}
	return parsed, nil
}

func (g *Gateway) committedBlockGas(ctx context.Context, height uint64, transactionCount int) (uint64, error) {
	var upstream cometBlockResults
	if err := g.client.getBounded(ctx, "/block_results", url.Values{"height": {strconv.FormatUint(height, 10)}}, &upstream, cometBlockReadBytes); err != nil {
		return 0, err
	}
	if upstream.Error != nil {
		return 0, errors.New(cometError(upstream.Error))
	}
	parsedHeight, err := strconv.ParseUint(upstream.Result.Height, 10, 64)
	if err != nil || parsedHeight != height || len(upstream.Result.TxsResults) != transactionCount {
		return 0, errors.New("CometBFT block result count does not match block transactions")
	}
	return committedBlockGasFromResults(upstream.Result.TxsResults)
}

func committedBlockGasFromResults(results []cometTxResult) (uint64, error) {
	var total uint64
	for _, result := range results {
		if result.Code != 0 {
			return 0, errors.New("CometBFT block result contains a failed transaction")
		}
		gas, err := parseCometGas(result.GasUsed)
		if err != nil || total > math.MaxUint64-gas {
			return 0, errors.New("CometBFT block result has invalid total gas evidence")
		}
		total += gas
	}
	return total, nil
}

func (g *Gateway) committedBlockGasLimit(ctx context.Context, height uint64) (uint64, bool, error) {
	var upstream cometConsensusParams
	if err := g.client.get(ctx, "/consensus_params", url.Values{"height": {strconv.FormatUint(height, 10)}}, &upstream); err != nil {
		return 0, false, err
	}
	if upstream.Error != nil {
		return 0, false, errors.New(cometError(upstream.Error))
	}
	parsedHeight, err := strconv.ParseUint(upstream.Result.BlockHeight, 10, 64)
	if err != nil || parsedHeight != height {
		return 0, false, errors.New("CometBFT consensus parameters height does not match fee history block")
	}
	maxGas, err := strconv.ParseInt(upstream.Result.ConsensusParams.Block.MaxGas, 10, 64)
	if err != nil {
		return 0, false, errors.New("CometBFT consensus max_gas is invalid")
	}
	if maxGas <= 0 {
		return 0, false, nil
	}
	return uint64(maxGas), true, nil
}

func evmCommittedBlock(evidence committedBlockEvidence, full bool, gasUsed uint64) map[string]any {
	transactions := make([]any, 0, len(evidence.RawTransactions))
	for index, raw := range evidence.RawTransactions {
		transaction, err := mappedAtCometIndex(evidence, uint64(index))
		if err != nil {
			if full || !errors.Is(err, errPQEthereumProjection) {
				return nil
			} // No fabricated transfer/receipt for a PQ container.
			transactions = append(transactions, consensus.SignedTransactionHash(raw))
			continue
		}
		if full {
			transactions = append(transactions, evmCommittedTransaction(transaction, uint32(index), raw))
		} else {
			transactions = append(transactions, transaction.Hash)
		}
	}
	var parentHash any
	if evidence.Block.ParentHash != "" {
		parentHash = "0x" + evidence.Block.ParentHash
	}
	result := map[string]any{
		"number":           hexEVMQuantity(evidence.Block.Height),
		"hash":             "0x" + evidence.Block.Hash,
		"parentHash":       parentHash,
		"timestamp":        hexEVMQuantity(uint64(evidence.Block.Time.Unix())),
		"miner":            "0x" + evidence.Block.Validator,
		"stateRoot":        "0x" + evidence.AppHash,
		"baseFeePerGas":    hexEVMQuantity(consensus.EthereumCompatibilityBaseFeePerGas),
		"gasUsed":          hexEVMQuantity(gasUsed),
		"transactions":     transactions,
		"transactionCount": hexEVMQuantity(uint64(len(transactions))),
	}
	if evidence.DataHash != "" {
		result["transactionsRoot"] = "0x" + evidence.DataHash
	}
	return result
}

func validateCommittedBlockLookupTagSyntax(raw json.RawMessage) error {
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return errors.New("block identifier must be a string")
	}
	switch value {
	case "latest", "safe", "finalized", "earliest", "pending":
		return nil
	}
	if !strings.HasPrefix(value, "0x") || len(value) < 3 {
		return errors.New("invalid canonical block quantity")
	}
	height, err := strconv.ParseUint(value[2:], 16, 64)
	if err != nil || value != hexEVMQuantity(height) {
		return errors.New("invalid canonical block quantity")
	}
	return nil
}

func parseCommittedBlockLookupTag(raw json.RawMessage, earliest, latest uint64) (uint64, bool, error) {
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return 0, false, errors.New("block identifier must be a string")
	}
	switch value {
	case "latest", "safe", "finalized":
		return latest, true, nil
	case "earliest":
		return earliest, true, nil
	case "pending":
		return 0, false, nil
	}
	if !strings.HasPrefix(value, "0x") || len(value) < 3 {
		return 0, false, errors.New("invalid canonical block quantity")
	}
	height, err := strconv.ParseUint(value[2:], 16, 64)
	if err != nil || value != hexEVMQuantity(height) {
		return 0, false, errors.New("invalid canonical block quantity")
	}
	if height < earliest || height > latest {
		return 0, false, nil
	}
	return height, true, nil
}

func (g *Gateway) committedTransaction(ctx context.Context, hash string) (cometTx, chain.Transaction, bool, error) {
	var upstream cometTxLookup
	if err := g.client.get(ctx, "/tx", url.Values{"hash": {hash}, "prove": {"true"}}, &upstream); err != nil {
		return cometTx{}, chain.Transaction{}, false, err
	}
	if upstream.Error != nil {
		message := cometError(upstream.Error)
		if !strings.Contains(strings.ToLower(message), "not found") {
			return cometTx{}, chain.Transaction{}, false, errors.New(message)
		}
		return g.committedEthereumTransaction(ctx, hash)
	}
	if isWholeEnvelope(upstream.Result.Tx) {
		return cometTx{}, chain.Transaction{}, false, errors.New("PQ Whole is a native batch container; Ethereum transaction and receipt projection is unsupported; query /transactions/pq/wholes/ with the original ABCI hash")
	}
	if isPQEthereumEnvelope(upstream.Result.Tx) {
		// The PQ reader requires explicit original index/result fields; the
		// ordinary compatibility struct cannot distinguish omitted index from 0.
		view, err := g.lookupPQEthereumABCI(ctx, hash)
		if err != nil {
			return cometTx{}, chain.Transaction{}, false, err
		}
		if view.ABCITransactionHash != hash {
			return cometTx{}, chain.Transaction{}, false, errors.New("PQ Ethereum outer lookup hash mismatch")
		}
		return view.indexed, view.transaction, view.Committed, nil
	}
	if _, unsupported, err := unmappedPQTransaction(upstream.Result); unsupported || err != nil {
		return cometTx{}, chain.Transaction{}, false, errors.New("native PQ envelope Ethereum projection is unsupported")
	}
	tx, err := g.mapCometTransaction(ctx, upstream.Result)
	if err != nil {
		return cometTx{}, chain.Transaction{}, false, err
	}
	if tx.Hash != hash {
		return cometTx{}, chain.Transaction{}, false, errors.New("CometBFT transaction lookup hash mismatch")
	}
	return upstream.Result, tx, true, nil
}

func (g *Gateway) committedEthereumTransaction(ctx context.Context, hash string) (cometTx, chain.Transaction, bool, error) {
	var receipt consensus.BFTEVMReceipt
	if err := g.queryABCIJSON(ctx, "/evm/receipts/"+hash, &receipt); err != nil {
		if err.Error() == "EVM receipt not found" {
			return g.committedPQEthereumOriginal(ctx, hash)
		}
		return cometTx{}, chain.Transaction{}, false, err
	}
	if err := consensus.ValidateBFTEVMReceipt(receipt); err != nil {
		return cometTx{}, chain.Transaction{}, false, fmt.Errorf("committed Ethereum receipt evidence is invalid: %w", err)
	}
	if receipt.TxHash != hash || (receipt.Action != consensus.EthereumLegacyTransferType && receipt.Action != consensus.EthereumAccessListTransferType && receipt.Action != consensus.EthereumDynamicFeeTransferType) {
		return cometTx{}, chain.Transaction{}, false, errors.New("committed Ethereum receipt evidence is invalid")
	}
	height := uint64(receipt.BlockHeight)
	evidence, err := g.blockAtHeight(ctx, height)
	if err != nil {
		return cometTx{}, chain.Transaction{}, false, err
	}
	if evidence.AppHash == "" || !blockHashPattern.MatchString(evidence.AppHash) {
		return cometTx{}, chain.Transaction{}, false, errors.New("committed Ethereum block is missing a valid AppHash")
	}
	if len(evidence.RawTransactions) > 0 && (evidence.DataHash == "" || !blockHashPattern.MatchString(evidence.DataHash)) {
		return cometTx{}, chain.Transaction{}, false, errors.New("committed Ethereum block is missing a valid data hash")
	}
	var results cometBlockResults
	if err := g.client.getBounded(ctx, "/block_results", url.Values{"height": {strconv.FormatUint(height, 10)}}, &results, cometBlockReadBytes); err != nil {
		return cometTx{}, chain.Transaction{}, false, err
	}
	if results.Error != nil {
		return cometTx{}, chain.Transaction{}, false, errors.New(cometError(results.Error))
	}
	resultHeight, err := strconv.ParseUint(results.Result.Height, 10, 64)
	if err != nil || resultHeight != height || len(results.Result.TxsResults) != len(evidence.RawTransactions) {
		return cometTx{}, chain.Transaction{}, false, errors.New("CometBFT Ethereum transaction result evidence is incomplete")
	}
	for index, raw := range evidence.RawTransactions {
		ethereumTx, err := consensus.DecodeEthereumValueTransfer(raw)
		if err != nil || ethereumTx.Hash != hash {
			continue
		}
		if err := ethereumTx.Verify(6423); err != nil || ethereumTx.EnvelopeType != receipt.Action {
			return cometTx{}, chain.Transaction{}, false, errors.New("committed Ethereum transaction signature, chain or envelope evidence is invalid")
		}
		mapped, err := mappedAtCometIndex(evidence, uint64(index))
		if err != nil {
			return cometTx{}, chain.Transaction{}, false, err
		}
		if mapped.Hash != hash || mapped.Type != ethereumTx.EnvelopeType || mapped.From != receipt.From || mapped.To != receipt.To || mapped.BlockNum != height ||
			mapped.Amount != ethereumTx.Value || mapped.Fee != ethereumTx.Fee || mapped.Nonce != ethereumTx.Nonce {
			return cometTx{}, chain.Transaction{}, false, errors.New("committed Ethereum receipt does not match block transaction evidence")
		}
		txResult := results.Result.TxsResults[index]
		gasUsed, gasErr := parseCometGas(txResult.GasUsed)
		if txResult.Code != 0 || gasErr != nil || gasUsed != ethereumTx.EthereumExecutionGas() {
			return cometTx{}, chain.Transaction{}, false, errors.New("committed Ethereum receipt points to invalid CometBFT execution evidence")
		}
		cometHash := strings.ToUpper(strings.TrimPrefix(consensus.SignedTransactionHash(raw), "0x"))
		return cometTx{
			Hash: cometHash, Height: strconv.FormatUint(height, 10), Index: uint32(index),
			TxResult: txResult, Tx: raw,
		}, mapped, true, nil
	}
	return cometTx{}, chain.Transaction{}, false, errors.New("committed Ethereum receipt has no matching block transaction")
}

func evmCommittedTransaction(t chain.Transaction, index uint32, raws ...[]byte) map[string]any {
	if t.Type == consensus.PQEthereumValueType {
		if len(raws) != 1 {
			return nil
		}
		wire, intent, err := consensus.DecodePQEthereumValueTransaction(raws[0])
		if err != nil {
			return nil
		}
		return pqEthereumEVMTransaction(t, index, wire, raws[0], intent)
	}
	var to any = t.To
	input, gas, gasPrice, txType := "0x", "0x1", "0x1", "0x0"
	value := hexEVMQuantity(uint64(t.Amount))
	nonce := t.Nonce
	var raw []byte
	var ethereumEnvelope *consensus.EthereumValueTransfer
	var ideAction consensus.SignedApplicationAction
	var ideVerified bool
	if len(raws) > 0 {
		raw = raws[0]
	}
	if isIDEFeeProjection(t.Type) {
		ideAction, ideVerified = verifiedIDEFeeAction(t, raw)
		if !ideVerified {
			return nil
		}
	}
	if ethereumTx, err := consensus.DecodeEthereumValueTransfer(raw); err == nil {
		ethereumEnvelope = &ethereumTx
		nonce = ethereumTx.Nonce
		gas = hexEVMQuantity(ethereumTx.GasLimit)
		gasPrice = hexEVMQuantity(ethereumTx.GasPrice)
		txType = hexEVMQuantity(uint64(ethereumTx.TransactionType))
		if ethereumTx.OriginalAdapter {
			// The original adapter signs whole-YNXT values in wei. This is
			// the original RLP value, not a rewritten signed transaction.
			value = ethnative.Quantity(ethnative.Wei(ethereumTx.Value))
		}
	} else if native, ok := verifiedNativeEVMTransfer(t, raw); ok {
		value = ethnative.Quantity(ethnative.Wei(native.Amount))
		gasPrice = ethnative.Quantity(ethnative.Wei(native.Fee))
	} else if ideVerified {
		gasPrice = ethnative.Quantity(ethnative.Wei(ideAction.Fee))
		if ideAction.Action == consensus.ActionIDEContractCall {
			var payload consensus.IDEContractCallPayload
			if json.Unmarshal(ideAction.Payload, &payload) == nil {
				to, input = payload.Address, payload.Calldata
			}
		}
	}
	if t.To == "" {
		to = nil
	}
	result := map[string]any{
		"hash": t.Hash, "from": t.From, "to": to,
		"value": value, "nonce": hexEVMQuantity(nonce),
		"blockHash":   "0x" + strings.ToLower(strings.TrimPrefix(t.BlockHash, "0x")),
		"blockNumber": hexEVMQuantity(t.BlockNum), "transactionIndex": hexEVMQuantity(uint64(index)),
		"gas": gas, "gasPrice": gasPrice, "input": input, "type": txType,
	}
	if ethereumEnvelope != nil {
		result["chainId"] = hexEVMQuantity(uint64(ethereumEnvelope.ChainID))
		result["v"] = hexEVMQuantity(ethereumEnvelope.V)
		result["r"] = "0x" + hex.EncodeToString(ethereumEnvelope.R[:])
		result["s"] = "0x" + hex.EncodeToString(ethereumEnvelope.S[:])
		if ethereumEnvelope.TransactionType == consensus.EthereumAccessListType || ethereumEnvelope.TransactionType == consensus.EthereumDynamicFeeType {
			result["accessList"] = []any{}
			result["yParity"] = hexEVMQuantity(uint64(ethereumEnvelope.RecoveryID))
		}
		if ethereumEnvelope.TransactionType == consensus.EthereumDynamicFeeType {
			result["maxPriorityFeePerGas"] = hexEVMQuantity(ethereumEnvelope.MaxPriorityFeePerGas)
			result["maxFeePerGas"] = hexEVMQuantity(ethereumEnvelope.MaxFeePerGas)
		}
	}
	return result
}

func verifiedNativeEVMTransfer(t chain.Transaction, raw []byte) (consensus.SignedTransaction, bool) {
	native, err := consensus.DecodeSignedTransaction(raw)
	if err != nil || native.Verify(6423) != nil || native.From != t.From || native.To != t.To || native.Amount != t.Amount || native.Fee != t.Fee || native.Nonce != t.Nonce || consensus.SignedTransactionHash(raw) != t.Hash {
		return consensus.SignedTransaction{}, false
	}
	return native, true
}

func isIDEFeeProjection(kind string) bool {
	return kind == consensus.ActionIDEContractCall || kind == consensus.ActionIDEContractDeploy
}

// The action is the original signed native envelope, not an Ethereum RLP.
// No mapped fields may supply or change its fee, sender, target or identity.
func verifiedIDEFeeAction(t chain.Transaction, raw []byte) (consensus.SignedApplicationAction, bool) {
	action, err := consensus.DecodeSignedApplicationAction(raw)
	if err != nil || !isIDEFeeProjection(action.Action) || action.Verify(6423) != nil || action.Action != t.Type || action.Signer != t.From || action.Nonce != t.Nonce || action.Fee != t.Fee || action.Fee <= 0 || t.Amount != 0 || consensus.ApplicationActionHash(raw) != t.Hash {
		return consensus.SignedApplicationAction{}, false
	}
	if action.Action == consensus.ActionIDEContractCall {
		var payload consensus.IDEContractCallPayload
		if json.Unmarshal(action.Payload, &payload) != nil || payload.Address != t.To {
			return consensus.SignedApplicationAction{}, false
		}
	} else if t.To != "" {
		return consensus.SignedApplicationAction{}, false
	}
	return action, true
}

// Bind a fee projection to one configured-RPC block and result set. This does
// not claim independent consensus finality.
func (g *Gateway) validateIDEFeeProjection(ctx context.Context, tx chain.Transaction, index uint32, raw []byte) error {
	evidence, err := g.blockAtHeight(ctx, tx.BlockNum)
	if err != nil {
		return err
	}
	results, err := g.wholeBlockResults(ctx, tx.BlockNum, len(evidence.RawTransactions))
	if err != nil {
		return err
	}
	if err := validateIDEFeeBlock(evidence, results); err != nil {
		return err
	}
	return validateIDEFeeAtIndex(tx, index, raw, evidence, results)
}

// Once per block, not once per IDE action; callers retain this same evidence
// and the same complete block-result slice through the per-index checks.
func validateIDEFeeBlock(evidence committedBlockEvidence, results []cometTxResult) error {
	if len(results) != len(evidence.RawTransactions) {
		return errors.New("IDE fee block result count differs from original transactions")
	}
	transactions := make(cmttypes.Txs, len(evidence.RawTransactions))
	for i, item := range evidence.RawTransactions {
		transactions[i] = cmttypes.Tx(item)
	}
	if evidence.DataHash == "" || !strings.EqualFold(evidence.DataHash, hex.EncodeToString(transactions.Hash())) {
		return errors.New("IDE fee source block data hash differs from original transactions")
	}
	return nil
}

func validateIDEFeeAtIndex(tx chain.Transaction, index uint32, raw []byte, evidence committedBlockEvidence, results []cometTxResult) error {
	if _, ok := verifiedIDEFeeAction(tx, raw); !ok {
		return errors.New("IDE fee source does not match the original signed action")
	}
	if uint64(index) >= uint64(len(evidence.RawTransactions)) || uint64(index) >= uint64(len(results)) || !bytes.Equal(evidence.RawTransactions[index], raw) || evidence.Block.Height != tx.BlockNum || evidence.Block.Hash != strings.TrimPrefix(tx.BlockHash, "0x") {
		return errors.New("IDE fee source has no matching original block position")
	}
	mapped, err := mappedAtCometIndex(evidence, uint64(index))
	if err != nil || mapped.Hash != tx.Hash || mapped.Type != tx.Type || mapped.From != tx.From || mapped.To != tx.To || mapped.Fee != tx.Fee || mapped.Nonce != tx.Nonce {
		return errors.New("IDE fee source differs from original block transaction")
	}
	gas, err := parseCometGas(results[index].GasUsed)
	if err != nil || gas != 1 || results[index].Code != 0 {
		return errors.New("IDE fee execution gas or result unavailable")
	}
	return nil
}

func evmIDEReceipt(t chain.Transaction, index uint32, gasUsed, cumulativeGasUsed uint64, receipt consensus.BFTEVMReceipt, logs []map[string]any, raws ...[]byte) map[string]any {
	base := evmCommittedReceipt(t, index, gasUsed, cumulativeGasUsed, raws...)
	if base == nil {
		return nil
	}
	if receipt.To != "" {
		base["to"] = receipt.To
	}
	if receipt.ContractAddress != "" {
		base["contractAddress"] = receipt.ContractAddress
	}
	base["logs"], base["logsBloom"] = logs, evmLogsBloom(receipt.Logs)
	return base
}

func evmCommittedReceipt(t chain.Transaction, index uint32, gasUsed, cumulativeGasUsed uint64, raws ...[]byte) map[string]any {
	if t.Type == consensus.PQEthereumValueType {
		if len(raws) != 1 {
			return nil
		}
		_, intent, err := consensus.DecodePQEthereumValueTransaction(raws[0])
		if err != nil {
			return nil
		}
		return pqEthereumEVMReceipt(t, index, gasUsed, cumulativeGasUsed, raws[0], intent)
	}
	var to any = t.To
	var ideAction consensus.SignedApplicationAction
	var ideVerified bool
	if isIDEFeeProjection(t.Type) {
		if len(raws) != 1 {
			return nil
		}
		ideAction, ideVerified = verifiedIDEFeeAction(t, raws[0])
		if !ideVerified {
			return nil
		}
	}
	if t.To == "" {
		to = nil
	}
	effectiveGasPrice, txType := "0x1", "0x0"
	if len(raws) > 0 {
		if ethereumTx, err := consensus.DecodeEthereumValueTransfer(raws[0]); err == nil {
			effectiveGasPrice = hexEVMQuantity(ethereumTx.GasPrice)
			txType = hexEVMQuantity(uint64(ethereumTx.TransactionType))
		} else if ideVerified {
			if gasUsed != 1 {
				return nil
			}
			effectiveGasPrice = ethnative.Quantity(ethnative.Wei(ideAction.Fee))
		} else if native, ok := verifiedNativeEVMTransfer(t, raws[0]); ok {
			if gasUsed != 1 {
				return nil
			}
			effectiveGasPrice = ethnative.Quantity(ethnative.Wei(native.Fee))
		}
	}
	return map[string]any{
		"transactionHash":  t.Hash,
		"transactionIndex": hexEVMQuantity(uint64(index)),
		"blockHash":        "0x" + strings.ToLower(strings.TrimPrefix(t.BlockHash, "0x")),
		"blockNumber":      hexEVMQuantity(t.BlockNum),
		"from":             t.From, "to": to, "contractAddress": nil,
		"cumulativeGasUsed": hexEVMQuantity(cumulativeGasUsed), "gasUsed": hexEVMQuantity(gasUsed),
		"effectiveGasPrice": effectiveGasPrice, "status": "0x1", "type": txType,
		"logs": []any{}, "logsBloom": "0x" + strings.Repeat("0", 512),
	}
}

func (g *Gateway) committedCumulativeGas(ctx context.Context, height uint64, index uint32, expectedGas uint64) (uint64, error) {
	var upstream cometBlockResults
	if err := g.client.getBounded(ctx, "/block_results", url.Values{"height": {strconv.FormatUint(height, 10)}}, &upstream, cometBlockReadBytes); err != nil {
		return 0, err
	}
	if upstream.Error != nil {
		return 0, errors.New(cometError(upstream.Error))
	}
	parsedHeight, err := strconv.ParseUint(upstream.Result.Height, 10, 64)
	if err != nil || parsedHeight != height || uint64(index) >= uint64(len(upstream.Result.TxsResults)) {
		return 0, errors.New("CometBFT block result evidence does not match transaction height/index")
	}
	var cumulative uint64
	for i := uint32(0); i <= index; i++ {
		result := upstream.Result.TxsResults[i]
		if result.Code != 0 {
			return 0, errors.New("CometBFT block result contains a failed transaction before receipt index")
		}
		gas, err := parseCometGas(result.GasUsed)
		if err != nil || cumulative > math.MaxUint64-gas {
			return 0, errors.New("CometBFT block result has invalid cumulative gas evidence")
		}
		cumulative += gas
	}
	resultGas, err := parseCometGas(upstream.Result.TxsResults[index].GasUsed)
	if err != nil || resultGas != expectedGas {
		return 0, errors.New("CometBFT transaction and block result gas evidence mismatch")
	}
	return cumulative, nil
}

func parseCometGas(raw string) (uint64, error) {
	value, err := strconv.ParseUint(strings.TrimSpace(raw), 10, 64)
	if err != nil || value == 0 {
		return 0, errors.New("CometBFT transaction result has invalid gas_used evidence")
	}
	return value, nil
}

func (g *Gateway) validateEVMLogFilter(ctx context.Context, params []json.RawMessage) error {
	_, err := g.parseCommittedLogFilter(ctx, params)
	return err
}

type committedEVMLogFilter struct {
	from      uint64
	to        uint64
	addresses map[string]struct{}
	topics    [][]string
}

func (g *Gateway) parseCommittedLogFilter(ctx context.Context, params []json.RawMessage) (committedEVMLogFilter, error) {
	if len(params) > 1 {
		return committedEVMLogFilter{}, errors.New("eth_getLogs accepts at most one filter")
	}
	status, err := g.status(ctx)
	if err != nil {
		return committedEVMLogFilter{}, err
	}
	filter := committedEVMLogFilter{from: status.Height, to: status.Height}
	earliest := status.EarliestBlockHeight
	if g.migrationHeight != 0 {
		// Only logs have an explicit immutable source-history reader. Other
		// state/block tag methods must retain their existing Comet boundary.
		earliest = 0
	}
	if len(params) == 1 && string(params[0]) != "null" {
		var rawFilter map[string]json.RawMessage
		if err := json.Unmarshal(params[0], &rawFilter); err != nil {
			return committedEVMLogFilter{}, errors.New("eth_getLogs filter must be an object")
		}
		for key := range rawFilter {
			switch key {
			case "fromBlock", "toBlock", "address", "topics":
			default:
				return committedEVMLogFilter{}, fmt.Errorf("unsupported eth_getLogs filter field %q", key)
			}
		}
		if raw, ok := rawFilter["fromBlock"]; ok {
			filter.from, err = parseCommittedBlockTag(raw, earliest, status.Height)
			if err != nil {
				return committedEVMLogFilter{}, err
			}
		}
		if raw, ok := rawFilter["toBlock"]; ok {
			filter.to, err = parseCommittedBlockTag(raw, earliest, status.Height)
			if err != nil {
				return committedEVMLogFilter{}, err
			}
		}
		if raw, ok := rawFilter["address"]; ok {
			if err := validateEVMAddresses(raw); err != nil {
				return committedEVMLogFilter{}, err
			}
			filter.addresses = map[string]struct{}{}
			var one string
			if json.Unmarshal(raw, &one) == nil {
				filter.addresses[one] = struct{}{}
			} else {
				var many []string
				_ = json.Unmarshal(raw, &many)
				for _, address := range many {
					filter.addresses[address] = struct{}{}
				}
			}
		}
		if raw, ok := rawFilter["topics"]; ok {
			if err := validateEVMTopics(raw); err != nil {
				return committedEVMLogFilter{}, err
			}
			var positions []json.RawMessage
			_ = json.Unmarshal(raw, &positions)
			filter.topics = make([][]string, len(positions))
			for i, position := range positions {
				if string(position) == "null" {
					continue
				}
				var one string
				if json.Unmarshal(position, &one) == nil {
					filter.topics[i] = []string{one}
				} else {
					_ = json.Unmarshal(position, &filter.topics[i])
				}
			}
		}
	}
	if err := validateCommittedLogRange(filter.from, filter.to); err != nil {
		return committedEVMLogFilter{}, err
	}
	if g.migrationHeight != 0 && status.EarliestBlockHeight > g.migrationHeight && status.EarliestBlockHeight-g.migrationHeight > 1 && filter.to > g.migrationHeight && filter.from < status.EarliestBlockHeight {
		return committedEVMLogFilter{}, errors.New("requested logs include unavailable postmigration Comet history")
	}
	return filter, nil
}

func (g *Gateway) committedLogFilter(ctx context.Context, params []json.RawMessage) (committedEVMLogFilter, error) {
	return g.parseCommittedLogFilter(ctx, params)
}

func (g *Gateway) evmCommittedLogs(ctx context.Context, filter committedEVMLogFilter) ([]map[string]any, error) {
	result := make([]map[string]any, 0)
	if g.migrationHeight != 0 && filter.from <= g.migrationHeight {
		originalFilter := filter
		if originalFilter.to > g.migrationHeight {
			originalFilter.to = g.migrationHeight
		}
		original, err := g.importedEVMLogs(ctx, originalFilter)
		if err != nil {
			return nil, err
		}
		result = append(result, original...)
		if filter.to <= g.migrationHeight {
			return result, nil
		}
		// filter.to > migrationHeight above proves this addition cannot wrap.
		filter.from = g.migrationHeight + 1
	}
	var records []consensus.BFTEVMLog
	if err := g.queryABCIJSON(ctx, "/evm/logs", &records); err != nil {
		return nil, err
	}
	ordinals := make(map[string]uint64, len(records))
	perBlock := map[int64]uint64{}
	for _, record := range records {
		ordinals[record.AuditHash] = perBlock[record.BlockHeight]
		perBlock[record.BlockHeight]++
	}
	cache := map[string]struct {
		upstream cometTx
		tx       chain.Transaction
	}{}
	for _, record := range records {
		if uint64(record.BlockHeight) < filter.from || uint64(record.BlockHeight) > filter.to || !committedLogMatches(record, filter) {
			continue
		}
		evidence, ok := cache[record.TxHash]
		if !ok {
			upstream, tx, found, err := g.committedTransaction(ctx, record.TxHash)
			if err != nil {
				return nil, err
			}
			if !found {
				return nil, errors.New("committed IDE log transaction is unavailable")
			}
			evidence = struct {
				upstream cometTx
				tx       chain.Transaction
			}{upstream, tx}
			cache[record.TxHash] = evidence
		}
		if uint64(record.BlockHeight) != evidence.tx.BlockNum {
			return nil, errors.New("committed IDE log height mismatch")
		}
		result = append(result, mapEVMLog(record, evidence.tx, evidence.upstream.Index, ordinals[record.AuditHash]))
	}
	return result, nil
}

func committedLogMatches(log consensus.BFTEVMLog, filter committedEVMLogFilter) bool {
	if len(filter.addresses) > 0 {
		if _, ok := filter.addresses[log.Address]; !ok {
			return false
		}
	}
	for i, accepted := range filter.topics {
		if len(accepted) == 0 {
			continue
		}
		if i >= len(log.Topics) {
			return false
		}
		matched := false
		for _, topic := range accepted {
			if topic == log.Topics[i] {
				matched = true
				break
			}
		}
		if !matched {
			return false
		}
	}
	return true
}

func (g *Gateway) evmReceiptLogs(ctx context.Context, receipt consensus.BFTEVMReceipt, tx chain.Transaction, index uint32) ([]map[string]any, error) {
	var records []consensus.BFTEVMLog
	if err := g.queryABCIJSON(ctx, "/evm/logs", &records); err != nil {
		return nil, err
	}
	perBlock, ordinals := map[int64]uint64{}, map[string]uint64{}
	for _, record := range records {
		ordinals[record.AuditHash] = perBlock[record.BlockHeight]
		perBlock[record.BlockHeight]++
	}
	logs := make([]map[string]any, 0, len(receipt.Logs))
	for _, log := range receipt.Logs {
		logs = append(logs, mapEVMLog(log, tx, index, ordinals[log.AuditHash]))
	}
	return logs, nil
}

func mapEVMLog(log consensus.BFTEVMLog, tx chain.Transaction, txIndex uint32, logIndex uint64) map[string]any {
	return map[string]any{"address": log.Address, "topics": log.Topics, "data": log.Data, "blockNumber": hexEVMQuantity(tx.BlockNum), "transactionHash": log.TxHash, "transactionIndex": hexEVMQuantity(uint64(txIndex)), "blockHash": "0x" + strings.ToLower(strings.TrimPrefix(tx.BlockHash, "0x")), "logIndex": hexEVMQuantity(logIndex), "removed": false}
}

func evmLogsBloom(logs []consensus.BFTEVMLog) string {
	bloom := make([]byte, 256)
	for _, log := range logs {
		bloomAdd(bloom, strings.TrimPrefix(log.Address, "0x"))
		for _, topic := range log.Topics {
			bloomAdd(bloom, strings.TrimPrefix(topic, "0x"))
		}
	}
	return "0x" + hex.EncodeToString(bloom)
}

func bloomAdd(bloom []byte, value string) {
	raw, err := hex.DecodeString(value)
	if err != nil {
		return
	}
	hash := sha3.NewLegacyKeccak256()
	_, _ = hash.Write(raw)
	digest := hash.Sum(nil)
	for i := 0; i < 6; i += 2 {
		bit := (uint16(digest[i])<<8 | uint16(digest[i+1])) & 2047
		bloom[255-int(bit/8)] |= byte(1 << (bit % 8))
	}
}

func validateCommittedLogRange(from, to uint64) error {
	if from > to {
		return errors.New("eth_getLogs fromBlock exceeds toBlock")
	}
	if to-from >= maxEVMLogBlockRange {
		return fmt.Errorf("eth_getLogs block range exceeds %d blocks", maxEVMLogBlockRange)
	}
	return nil
}

func parseCommittedBlockTag(raw json.RawMessage, earliest, latest uint64) (uint64, error) {
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return 0, errors.New("block tag must be a string")
	}
	switch value {
	case "latest", "safe", "finalized":
		return latest, nil
	case "earliest":
		return earliest, nil
	case "pending":
		return 0, errors.New("pending logs are not committed")
	}
	if !strings.HasPrefix(value, "0x") || len(value) < 3 {
		return 0, errors.New("invalid canonical block tag")
	}
	height, err := strconv.ParseUint(value[2:], 16, 64)
	if err != nil || value != hexEVMQuantity(height) {
		return 0, errors.New("invalid canonical block tag")
	}
	if height < earliest || height > latest {
		return 0, errors.New("block tag is outside retained committed history")
	}
	return height, nil
}

func validateEVMAddresses(raw json.RawMessage) error {
	var one string
	if json.Unmarshal(raw, &one) == nil {
		if isCanonicalEVMAddress(one) {
			return nil
		}
		return errors.New("invalid canonical log address")
	}
	var many []string
	if err := json.Unmarshal(raw, &many); err != nil || len(many) == 0 || len(many) > 64 {
		return errors.New("log address must be a string or bounded non-empty string array")
	}
	for _, address := range many {
		if !isCanonicalEVMAddress(address) {
			return errors.New("invalid canonical log address")
		}
	}
	return nil
}

func validateEVMTopics(raw json.RawMessage) error {
	var topics []json.RawMessage
	if err := json.Unmarshal(raw, &topics); err != nil || len(topics) > 4 {
		return errors.New("log topics must be an array with at most four positions")
	}
	for _, position := range topics {
		if string(position) == "null" {
			continue
		}
		var one string
		if json.Unmarshal(position, &one) == nil {
			if !evmTopicPattern.MatchString(one) {
				return errors.New("invalid canonical log topic")
			}
			continue
		}
		var many []string
		if err := json.Unmarshal(position, &many); err != nil || len(many) == 0 || len(many) > 64 {
			return errors.New("topic alternatives must be a bounded non-empty string array")
		}
		for _, topic := range many {
			if !evmTopicPattern.MatchString(topic) {
				return errors.New("invalid canonical log topic")
			}
		}
	}
	return nil
}

func isCanonicalEVMAddress(value string) bool {
	return evmAddressPattern.MatchString(value)
}

func hexEVMQuantity(value uint64) string { return fmt.Sprintf("0x%x", value) }

var errPQEthereumProjection = errors.New("native PQ Ethereum transaction projection is unsupported")

// Projected native transfers may omit Whole/PQ containers. Resolve by the
// original raw Comet index and verified envelope identity, never by the index
// into that shorter slice. A container does not acquire Ethereum semantics.
func mappedAtCometIndex(evidence committedBlockEvidence, index uint64) (chain.Transaction, error) {
	if index >= uint64(len(evidence.RawTransactions)) {
		return chain.Transaction{}, errors.New("Comet transaction index is outside original block evidence")
	}
	raw := evidence.RawTransactions[index]
	if isPQEthereumEnvelope(raw) {
		return mappedPQEthereumAtCometIndex(evidence, index)
	}
	if isWholeEnvelope(raw) {
		return chain.Transaction{}, fmt.Errorf("%w: PQ Whole requires the original native batch evidence", errPQEthereumProjection)
	}
	if _, unsupported, err := unmappedPQTransaction(cometTx{Hash: strings.TrimPrefix(consensus.SignedTransactionHash(raw), "0x"), Height: strconv.FormatUint(evidence.Block.Height, 10), Index: uint32(index), Tx: raw}); err != nil {
		return chain.Transaction{}, err
	} else if unsupported {
		return chain.Transaction{}, errPQEthereumProjection
	}
	original, err := mappedTransaction(raw, evidence.Block.Height, evidence.Block.Hash, evidence.Block.Time)
	if err != nil {
		return chain.Transaction{}, err
	}
	candidates := evidence.Block.Transactions
	if evidence.MappedTransactionIndexes != nil {
		if len(evidence.MappedTransactionIndexes) != len(evidence.RawTransactions) {
			return chain.Transaction{}, errors.New("Comet projection index count is inconsistent")
		}
		mappedIndex := evidence.MappedTransactionIndexes[index]
		if mappedIndex < 0 || mappedIndex >= len(candidates) {
			return chain.Transaction{}, errors.New("original Comet index has no ordinary transaction projection")
		}
		candidates = candidates[mappedIndex : mappedIndex+1]
	}
	for _, mapped := range candidates {
		if mapped.Hash == original.Hash {
			if mapped.Type != original.Type || mapped.From != original.From || mapped.To != original.To || mapped.Amount != original.Amount || mapped.Fee != original.Fee || mapped.Nonce != original.Nonce || mapped.BlockNum != original.BlockNum || mapped.BlockHash != original.BlockHash {
				return chain.Transaction{}, errors.New("mapped transaction differs from original Comet index evidence")
			}
			return mapped, nil
		}
	}
	return chain.Transaction{}, errors.New("original Comet transaction has no verified mapped evidence")
}
