package consensus

import (
	"encoding/json"
	"sort"

	abci "github.com/cometbft/cometbft/abci/types"
)

const MaxIDEContractPageSize = 100

type IDEContractPageQuery struct {
	Limit int    `json:"limit"`
	After string `json:"after,omitempty"`
}

type IDEContractSummary struct {
	Address string `json:"address"`
	Name    string `json:"name"`
}

type IDEContractPage struct {
	Contracts []IDEContractSummary `json:"contracts"`
	NextAfter string               `json:"nextAfter,omitempty"`
}

func queryIDEContractPage(height int64, contracts []BFTContract, data []byte) (*abci.ResponseQuery, error) {
	response := &abci.ResponseQuery{Height: height}
	var query IDEContractPageQuery
	if len(data) > 128 || json.Unmarshal(data, &query) != nil ||
		query.Limit < 1 || query.Limit > MaxIDEContractPageSize || (query.After != "" && !IsNativeAddress(query.After)) {
		response.Code, response.Log = 1, "invalid IDE contract page query"
		return response, nil
	}
	// Contracts are sorted by canonical address. The cursor is exclusive.
	start := sort.Search(len(contracts), func(i int) bool { return contracts[i].Address > query.After })
	end := start + min(query.Limit, len(contracts)-start)
	page := IDEContractPage{Contracts: make([]IDEContractSummary, end-start)}
	for i, contract := range contracts[start:end] {
		page.Contracts[i] = IDEContractSummary{Address: contract.Address, Name: contract.Name}
	}
	if end < len(contracts) {
		page.NextAfter = contracts[end-1].Address
	}
	var err error
	response.Value, err = json.Marshal(page)
	return response, err
}
