package consensus

import (
	"encoding/json"
	"sort"
	"strings"

	abci "github.com/cometbft/cometbft/abci/types"
)

const (
	MaxIDEContractPageSize  = 100
	MaxIDEContractNameBytes = 64
)

type IDEContractPageQuery struct {
	Limit int    `json:"limit"`
	After string `json:"after,omitempty"`
	Name  string `json:"name,omitempty"`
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
	if len(data) > 512 || json.Unmarshal(data, &query) != nil ||
		query.Limit < 1 || query.Limit > MaxIDEContractPageSize || (query.After != "" && !IsNativeAddress(query.After)) ||
		len(query.Name) > MaxIDEContractNameBytes || query.Name != strings.TrimSpace(query.Name) {
		response.Code, response.Log = 1, "invalid IDE contract page query"
		return response, nil
	}
	// Contracts are sorted by canonical address. The cursor is exclusive.
	start := sort.Search(len(contracts), func(i int) bool { return contracts[i].Address > query.After })
	page := IDEContractPage{Contracts: make([]IDEContractSummary, 0, min(query.Limit, len(contracts)-start))}
	for _, contract := range contracts[start:] {
		if query.Name != "" && contract.Name != query.Name {
			continue
		}
		if len(page.Contracts) == query.Limit {
			page.NextAfter = page.Contracts[len(page.Contracts)-1].Address
			break
		}
		page.Contracts = append(page.Contracts, IDEContractSummary{Address: contract.Address, Name: contract.Name})
	}
	var err error
	response.Value, err = json.Marshal(page)
	return response, err
}
