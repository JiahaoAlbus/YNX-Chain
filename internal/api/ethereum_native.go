package api

import (
	"bytes"
	"encoding/hex"
	"errors"
	"fmt"
	"hash"
	"math"
	"math/big"
	"strings"

	"github.com/JiahaoAlbus/YNX-Chain/internal/accountaddress"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ethnative"
	"golang.org/x/crypto/sha3"
)

var (
	nativeGasPriceQuantity    = ethnative.Quantity(big.NewInt(ethnative.GasPriceWei))
	nativeTransferGasQuantity = hexQuantity(ethnative.TransferGas)
	nativeWeiUnitQuantity     = ethnative.Quantity(ethnative.Wei(1))
)

func rpcUnsupported(message string) error { return &rpcMethodError{code: -32004, message: message} }

func (s *Server) ethereumNativeResult(method string, params []any) (any, bool, error) {
	respond := func(v any, e error) (any, bool, error) { return v, true, e }
	switch method {
	case "eth_gasPrice":
		if len(params) != 0 {
			return respond(nil, rpcInvalidParams("eth_gasPrice accepts no parameters"))
		}
		return respond(nativeGasPriceQuantity, nil)
	case "eth_maxPriorityFeePerGas", "eth_feeHistory":
		return respond(nil, rpcUnsupported("YNX native adapter uses legacy fixed fees; EIP-1559 is unsupported; use eth_gasPrice"))
	case "ynx_getFeeModel":
		if len(params) != 0 {
			return respond(nil, rpcInvalidParams("ynx_getFeeModel accepts no parameters"))
		}
		return respond(map[string]any{"version": "ynx-ethereum-native-v1", "enabled": s.devnet.EthereumNativeTransfersEnabled(), "chainId": hexQuantity(uint64(s.networkConfig.ChainID)), "transactionType": "0x0", "feeYNXT": "1", "feeWei": nativeWeiUnitQuantity, "gas": nativeTransferGasQuantity, "gasPrice": nativeGasPriceQuantity, "decimals": 18, "amountQuantumWei": nativeWeiUnitQuantity, "scope": "whole-YNXT plain native transfers", "fullEVM": false, "eip1559": false, "durability": durabilityModel()}, nil)
	case "eth_getBalance", "eth_getTransactionCount", "eth_getCode":
		if len(params) < 1 || len(params) > 2 {
			return respond(nil, rpcInvalidParams(method+" requires address and optional latest/pending tag"))
		}
		addr, err := ethereumAddress(params[0])
		if err != nil {
			return respond(nil, rpcInvalidParams(err.Error()))
		}
		if len(params) == 2 && params[1] != "latest" && params[1] != "pending" {
			return respond(nil, rpcInvalidParams("only latest/pending state is supported"))
		}
		if method == "eth_getCode" {
			_, exists := s.devnet.Contract(addr)
			if !exists {
				return respond("0x", nil)
			}
			return respond(nil, rpcUnsupported("contract has no Ethereum runtime bytecode representation"))
		}
		acct, ok := s.devnet.Account(addr)
		if !ok {
			return respond("0x0", nil)
		}
		if method == "eth_getTransactionCount" {
			return respond(hexQuantity(acct.Nonce), nil)
		}
		if acct.Balance < 0 {
			return respond(nil, errors.New("negative native ledger balance"))
		}
		return respond(ethnative.Quantity(ethnative.Wei(acct.Balance)), nil)
	case "eth_estimateGas":
		if err := s.estimateEthereumNative(params); err != nil {
			return respond(nil, err)
		}
		return respond(hexQuantity(ethnative.TransferGas), nil)
	case "eth_sendTransaction":
		return respond(nil, rpcUnsupported("node holds no Ethereum signing keys; wallet must sign a legacy transaction and use eth_sendRawTransaction"))
	case "eth_sendRawTransaction":
		if len(params) != 1 {
			return respond(nil, rpcInvalidParams("eth_sendRawTransaction requires one signed transaction"))
		}
		text, ok := params[0].(string)
		if !ok {
			return respond(nil, rpcInvalidParams("signed transaction must be hex data"))
		}
		raw, err := decodeRPCData(text, 16*1024)
		if err != nil {
			return respond(nil, rpcInvalidParams(err.Error()))
		}
		if bytes.HasPrefix(raw, []byte("{")) {
			return nil, false, nil
		} // Existing native JSON protocol remains distinct.
		eth, err := ethnative.Verify(raw, s.networkConfig.ChainID)
		if err != nil {
			return respond(nil, rpcTransactionRejected(err.Error()))
		}
		tx, _, err := s.devnet.SubmitSignedTransfer(chain.SignedTransferInput{Hash: eth.Hash, From: eth.From, To: eth.To, Amount: eth.Amount, Fee: 1, Nonce: eth.Nonce + 1, EthereumRaw: raw})
		if err != nil {
			return respond(nil, rpcBroadcastFailure(tx, err))
		}
		return respond(tx.Hash, nil)
	case "eth_getTransactionReceipt":
		result, err := s.transactionReceiptResult(params, true)
		return respond(result, err)
	case "eth_getTransactionByHash":
		hash, err := rpcTransactionHash(params)
		if err != nil {
			return respond(nil, err)
		}
		tx, index, found := s.devnet.TransactionFieldsWithIndex(hash)
		if !found {
			return respond(nil, nil)
		}
		result, err := s.ethereumTransaction(tx, index)
		return respond(result, err)
	case "eth_getBlockByNumber", "eth_getBlockByHash":
		lookup, full, err := parseEVMBlockLookup(method, params)
		if err != nil {
			return respond(nil, err)
		}
		if !full {
			result, err := s.nativeHashOnlyBlock(lookup)
			return respond(result, err)
		}
		block, found := lookup.block(s.devnet)
		if !found {
			return respond(nil, nil)
		}
		gas := nativeBlockFeeGas(block.Transactions)
		if err := nativeBlockGasLimitError(block, gas); err != nil {
			return respond(nil, err)
		}
		txs := make([]evmTransactionResponse, len(block.Transactions))
		firstPosition := make(map[string]uint64, len(block.Transactions))
		location := newEVMBlockLocation(block)
		for i, tx := range block.Transactions {
			index, exists := firstPosition[tx.Hash]
			if !exists {
				index = uint64(i)
				firstPosition[tx.Hash] = index
			}
			// Keep the historical lookup for a row whose recorded height differs.
			if tx.BlockNum > 0 && tx.BlockNum != block.Height {
				index = transactionIndex(s.devnet, tx)
			}
			item, err := s.ethereumTransactionAtLocation(tx, index, &location)
			if err != nil {
				return respond(nil, err)
			}
			txs[i] = item
		}
		bloom, err := nativeBlockLogsBloom(block.Transactions)
		if err != nil {
			return respond(nil, err)
		}
		return respond(nativeBlockResponse(block, txs, len(txs), gas, bloom), nil)
	}
	return nil, false, nil
}

func (s *Server) nativeHashOnlyBlock(lookup evmBlockLookup) (any, error) {
	var projection chain.BlockTransactionProjection
	var found bool
	switch {
	case lookup.latest:
		projection, found = s.devnet.LatestBlockTransactionProjection(), true
	case lookup.hash != "":
		projection, found = s.devnet.BlockTransactionProjectionByHash(lookup.hash)
	default:
		projection, found = s.devnet.BlockTransactionProjectionByHeight(lookup.height)
	}
	if !found {
		return nil, nil
	}
	gas := nativeCumulativeReceiptGas(projection.Fees)
	if err := nativeBlockGasLimitError(projection.Block, gas); err != nil {
		return nil, err
	}
	bloom, err := nativeLogsBloom(projection.Logs)
	if err != nil {
		return nil, err
	}
	return nativeBlockResponse(projection.Block, projection.Hashes, len(projection.Hashes), gas, bloom), nil
}

func nativeBlockGasLimitError(block chain.Block, gas *big.Int) error {
	// Native block production has no EVM gas scheduler. Preserve its history
	// and reject blocks outside the adapter's fee-equivalent projection.
	if gas.Cmp(new(big.Int).SetUint64(ethnative.MaxGasLimit)) <= 0 {
		return nil
	}
	return &rpcMethodError{
		code:    -32004,
		message: "native block exceeds the Ethereum adapter's fee-equivalent gas projection; use the native block endpoint",
		data: map[string]any{
			"status":      "native_block_projection_unsupported",
			"blockNumber": hexQuantity(block.Height), "blockHash": evmHash(block.Hash),
			"feeEquivalentGas": ethnative.Quantity(gas), "projectionGasLimit": hexQuantity(ethnative.MaxGasLimit),
			"gasSemantics":    "native fixed-fee accounting; no EVM block gas scheduling",
			"nativeBlockPath": fmt.Sprintf("/blocks/%d", block.Height),
		},
	}
}

func nativeBlockResponse(block chain.Block, transactions any, count int, gas *big.Int, bloom string) map[string]any {
	result := evmBlockProjection(block, transactions, count, ethnative.Quantity(gas), hexQuantity(ethnative.MaxGasLimit))
	result["difficulty"], result["totalDifficulty"], result["extraData"], result["nonce"], result["uncles"] = "0x0", "0x0", "0x", "0x0000000000000000", []any{}
	result["logsBloom"] = bloom
	// Absence of baseFeePerGas intentionally selects legacy fee mode.
	return result
}

func ethereumAddress(value any) (string, error) {
	text, ok := value.(string)
	if !ok || len(text) != 42 || !strings.HasPrefix(text, "0x") {
		return "", errors.New("expected 20-byte Ethereum address")
	}
	return accountaddress.Normalize(text)
}

func (s *Server) estimateEthereumNative(params []any) error {
	if len(params) < 1 || len(params) > 2 {
		return rpcInvalidParams("eth_estimateGas requires a transaction and optional latest/pending tag")
	}
	if len(params) == 2 && params[1] != "latest" && params[1] != "pending" {
		return rpcInvalidParams("only latest/pending estimates are supported")
	}
	call, ok := params[0].(map[string]any)
	if !ok {
		return rpcInvalidParams("transaction must be an object")
	}
	allowed := map[string]bool{"from": true, "to": true, "value": true, "data": true, "input": true, "gas": true, "gasPrice": true, "nonce": true, "chainId": true, "type": true}
	for name := range call {
		if !allowed[name] {
			return rpcUnsupported("unsupported native transaction field: " + name)
		}
	}
	to, err := ethereumAddress(call["to"])
	if err != nil {
		return rpcInvalidParams("plain transfer recipient required; contract creation unsupported")
	}
	if _, exists := s.devnet.Contract(to); exists {
		return rpcUnsupported("transfers to contracts are unsupported by the native adapter")
	}
	for _, name := range []string{"data", "input"} {
		if value, exists := call[name]; exists && value != "0x" {
			return rpcUnsupported("contract calldata is unsupported")
		}
	}
	quantity := func(name string, fallback *big.Int) (*big.Int, error) {
		value, exists := call[name]
		if !exists {
			return fallback, nil
		}
		text, ok := value.(string)
		if !ok {
			return nil, rpcInvalidParams(name + " must be a hex quantity")
		}
		n, err := ethnative.ParseQuantity(text)
		if err != nil {
			return nil, rpcInvalidParams(name + ": " + err.Error())
		}
		return n, nil
	}
	value, err := quantity("value", new(big.Int))
	if err != nil {
		return err
	}
	if _, err := ethnative.NativeAmount(value); err != nil {
		return rpcTransactionRejected(err.Error())
	}
	price, err := quantity("gasPrice", big.NewInt(ethnative.GasPriceWei))
	if err != nil {
		return err
	}
	if price.Cmp(big.NewInt(ethnative.GasPriceWei)) != 0 {
		return rpcTransactionRejected("gasPrice must equal the fixed native adapter quote")
	}
	gas, err := quantity("gas", new(big.Int).SetUint64(ethnative.TransferGas))
	if err != nil {
		return err
	}
	if !gas.IsUint64() || gas.Uint64() < ethnative.TransferGas || gas.Uint64() > ethnative.MaxGasLimit {
		return rpcTransactionRejected("native transfer gas limit must be between 25000 and 30000000")
	}
	for _, check := range []struct {
		name string
		want *big.Int
	}{{"chainId", big.NewInt(s.networkConfig.ChainID)}, {"type", new(big.Int)}} {
		got, err := quantity(check.name, check.want)
		if err != nil {
			return err
		}
		if got.Cmp(check.want) != 0 {
			return rpcUnsupported("unsupported " + check.name)
		}
	}
	nonce, err := quantity("nonce", nil)
	if err != nil {
		return err
	}
	if nonce != nil && (!nonce.IsUint64() || nonce.Uint64() == ^uint64(0)) {
		return rpcInvalidParams("nonce exceeds adapter range")
	}
	if from, exists := call["from"]; exists {
		address, err := ethereumAddress(from)
		if err != nil {
			return rpcInvalidParams(err.Error())
		}
		if address == to {
			return rpcTransactionRejected("native sender and recipient must differ")
		}
		acct, found := s.devnet.Account(address)
		if !found {
			return rpcTransactionRejected("insufficient funds for value plus gas budget")
		}
		if nonce != nil && nonce.Uint64() != acct.Nonce {
			return rpcTransactionRejected("nonce does not match next Ethereum account nonce")
		}
		budget := new(big.Int).Add(value, new(big.Int).Mul(gas, price))
		if ethnative.Wei(acct.Balance).Cmp(budget) < 0 {
			return rpcTransactionRejected("insufficient funds for value plus gas budget")
		}
	}
	return nil
}

func nativeBlockFeeGas(transactions []chain.Transaction) *big.Int {
	var sum int64
	for i := range transactions {
		fee := transactions[i].Fee
		if (fee > 0 && sum > math.MaxInt64-fee) || (fee < 0 && sum < math.MinInt64-fee) {
			// Keep the exact prefix and finish the remaining sum at full precision.
			total := big.NewInt(sum)
			var term big.Int
			for j := i; j < len(transactions); j++ {
				total.Add(total, term.SetInt64(transactions[j].Fee))
			}
			return total.Mul(total, term.SetUint64(ethnative.TransferGas))
		}
		sum += fee
	}
	return nativeFeeGas(sum)
}

func nativeFeeGas(fee int64) *big.Int {
	return new(big.Int).Mul(big.NewInt(fee), new(big.Int).SetUint64(ethnative.TransferGas))
}

const nativeLogBloomBytes = 256

var emptyNativeLogBloom = "0x" + strings.Repeat("0", 2*nativeLogBloomBytes)

type nativeLogBloom struct {
	hasher      hash.Hash
	bits        [nativeLogBloomBytes]byte
	decoded     [32]byte
	digest      [32]byte
	lastAddress string
	lastTopics  [4]string
}

func (b *nativeLogBloom) add(value string, size int) bool {
	if len(value) != 2+size*2 || !strings.HasPrefix(value, "0x") ||
		strings.ContainsAny(value[2:], "ABCDEF") {
		return false
	}
	if _, err := hex.Decode(b.decoded[:size], []byte(value[2:])); err != nil {
		return false
	}
	b.hasher.Reset()
	_, _ = b.hasher.Write(b.decoded[:size])
	sum := b.hasher.Sum(b.digest[:0])
	for i := 0; i < 6; i += 2 {
		bit := (int(sum[i])<<8 | int(sum[i+1])) & 2047
		b.bits[255-bit/8] |= 1 << uint(bit%8)
	}
	return true
}

func (b *nativeLogBloom) addLogs(logs []chain.EVMLog) error {
	if len(logs) == 0 {
		return nil
	}
	if b.hasher == nil {
		b.hasher = sha3.NewLegacyKeccak256()
	}
	// Track only the last validated value in each position.
	for _, log := range logs {
		if log.Address == "" || log.Address != b.lastAddress {
			if !b.add(log.Address, 20) {
				return errors.New("native event is not representable as Ethereum log data")
			}
			b.lastAddress = log.Address
		}
		for i, topic := range log.Topics {
			if i < len(b.lastTopics) && topic != "" && topic == b.lastTopics[i] {
				continue
			}
			if !b.add(topic, 32) {
				return errors.New("native event is not representable as Ethereum log data")
			}
			if i < len(b.lastTopics) {
				b.lastTopics[i] = topic
			}
		}
	}
	return nil
}

func (b *nativeLogBloom) encode() string {
	if b.hasher == nil {
		return emptyNativeLogBloom
	}
	var encoded [2 + 2*nativeLogBloomBytes]byte
	encoded[0], encoded[1] = '0', 'x'
	hex.Encode(encoded[2:], b.bits[:])
	return string(encoded[:])
}

func nativeBlockLogsBloom(transactions []chain.Transaction) (string, error) {
	var bloom nativeLogBloom
	for i := range transactions {
		if err := bloom.addLogs(transactions[i].Logs); err != nil {
			return "", err
		}
	}
	return bloom.encode(), nil
}

func nativeLogsBloom(logs []chain.EVMLog) (string, error) {
	var bloom nativeLogBloom
	if err := bloom.addLogs(logs); err != nil {
		return "", err
	}
	return bloom.encode(), nil
}

// The projection uses this fixed scale only as a read-only multiplier.
var nativeTransactionWeiScale = ethnative.WeiPerYNXT()

func (s *Server) ethereumTransaction(tx chain.Transaction, index uint64) (evmTransactionResponse, error) {
	return s.ethereumTransactionAtLocation(tx, index, nil)
}

func (s *Server) ethereumTransactionAtLocation(tx chain.Transaction, index uint64, location *evmBlockLocation) (evmTransactionResponse, error) {
	value := "0x0"
	switch tx.Amount {
	case 0:
	case 1:
		value = nativeWeiUnitQuantity
	default:
		value = ethnative.Quantity(new(big.Int).Mul(big.NewInt(tx.Amount), nativeTransactionWeiScale))
	}

	gas := "0x0"
	switch tx.Fee {
	case 0:
	case 1:
		gas = nativeTransferGasQuantity
	default:
		gas = ethnative.Quantity(nativeFeeGas(tx.Fee))
	}
	result := evmTxWithValueAndGas(tx, value, gas, nativeGasPriceQuantity, location)
	result.Type = "0x0"
	result.TransactionIndex = (*string)(nil)
	if tx.BlockNum > 0 {
		result.TransactionIndex = hexQuantity(index)
	}
	eth, present, err := ethnative.FromMemo(tx.Memo, s.networkConfig.ChainID)
	if err != nil {
		return evmTransactionResponse{}, err
	}
	if present {
		result.Gas, result.Nonce = hexQuantity(eth.Gas), hexQuantity(eth.Nonce)
		result.V, result.R, result.S = ethnative.Quantity(eth.V), fmt.Sprintf("0x%064x", eth.R), fmt.Sprintf("0x%064x", eth.S)
		result.ChainID = hexQuantity(uint64(s.networkConfig.ChainID))
		result.YnxTransactionEncoding = "ethereum-legacy-eip155"
	} else {
		result.YnxTransactionEncoding = "ynx-native"
	}
	return result, nil
}
