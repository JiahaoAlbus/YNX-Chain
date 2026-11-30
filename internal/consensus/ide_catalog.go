package consensus

import (
	"encoding/json"
	"regexp"
	"sort"
	"strings"

	abci "github.com/cometbft/cometbft/abci/types"
)

const (
	MaxIDEContractPageSize  = 100
	MaxIDEContractNameBytes = 64
	// A query can contain both name filters, with up to six JSON bytes per input byte.
	maxIDEContractPageQueryBytes = 1024
)

type IDEContractPageQuery struct {
	Limit           int    `json:"limit"`
	After           string `json:"after,omitempty"`
	Name            string `json:"name,omitempty"`
	NamePrefix      string `json:"namePrefix,omitempty"`
	Prefix          string `json:"prefix,omitempty"`
	Deployer        string `json:"deployer,omitempty"`
	IncludeDeployer bool   `json:"includeDeployer,omitempty"`
}

type IDEContractSummary struct {
	Address  string `json:"address"`
	Name     string `json:"name"`
	Deployer string `json:"deployer,omitempty"`
}

// IDEContractDetailSummary is the lightweight view of one committed contract.
type IDEContractDetailSummary struct {
	Address           string `json:"address"`
	Name              string `json:"name"`
	Deployer          string `json:"deployer"`
	RuntimeMode       string `json:"runtimeMode"`
	BlockHeight       int64  `json:"blockHeight"`
	LastUpdatedHeight int64  `json:"lastUpdatedHeight"`
}

const IDEContractSummaryView = "summary"

type IDEContractPage struct {
	Contracts []IDEContractSummary `json:"contracts"`
	NextAfter string               `json:"nextAfter,omitempty"`
}

var ideContractPrefixPattern = regexp.MustCompile(`^0x[0-9a-f]{1,40}$`)

func IsIDEContractPrefix(prefix string) bool { return ideContractPrefixPattern.MatchString(prefix) }

func queryIDEContractPage(height int64, contracts []BFTContract, data []byte) (*abci.ResponseQuery, error) {
	response := &abci.ResponseQuery{Height: height}
	var query IDEContractPageQuery
	if len(data) > maxIDEContractPageQueryBytes || json.Unmarshal(data, &query) != nil ||
		query.Limit < 1 || query.Limit > MaxIDEContractPageSize || (query.After != "" && !IsNativeAddress(query.After)) ||
		len(query.Name) > MaxIDEContractNameBytes || query.Name != strings.TrimSpace(query.Name) ||
		len(query.NamePrefix) > MaxIDEContractNameBytes || query.NamePrefix != strings.TrimSpace(query.NamePrefix) ||
		(query.Prefix != "" && !IsIDEContractPrefix(query.Prefix)) ||
		(query.Deployer != "" && !IsNativeAddress(query.Deployer)) {
		response.Code, response.Log = 1, "invalid IDE contract page query"
		return response, nil
	}
	const emptyPageJSON = `{"contracts":[]}`
	if query.Name != "" && !strings.HasPrefix(query.Name, query.NamePrefix) {
		response.Value = []byte(emptyPageJSON)
		return response, nil
	}
	var page IDEContractPage
	// Contracts are sorted by canonical address. The cursor is exclusive.
	start := sort.Search(len(contracts), func(i int) bool {
		return contracts[i].Address > query.After && contracts[i].Address >= query.Prefix
	})
	for i := start; i < len(contracts); i++ {
		contract := &contracts[i]
		if !strings.HasPrefix(contract.Address, query.Prefix) {
			break
		}
		if (query.Name != "" && contract.Name != query.Name) ||
			!strings.HasPrefix(contract.Name, query.NamePrefix) ||
			(query.Deployer != "" && contract.Deployer != query.Deployer) {
			continue
		}
		if cap(page.Contracts) == 0 {
			capacity := min(query.Limit, len(contracts)-i)
			if query.Prefix != "" && !strings.HasPrefix(contracts[i+capacity-1].Address, query.Prefix) {
				// Matching addresses are contiguous after the first matching row.
				capacity = sort.Search(capacity, func(offset int) bool {
					return !strings.HasPrefix(contracts[i+offset].Address, query.Prefix)
				})
			}
			page.Contracts = make([]IDEContractSummary, 0, capacity)
		}
		if len(page.Contracts) == query.Limit {
			page.NextAfter = page.Contracts[len(page.Contracts)-1].Address
			break
		}
		summary := IDEContractSummary{Address: contract.Address, Name: contract.Name}
		if query.IncludeDeployer || query.Deployer != "" {
			summary.Deployer = contract.Deployer
		}
		page.Contracts = append(page.Contracts, summary)
	}
	if len(page.Contracts) == 0 {
		response.Value = []byte(emptyPageJSON)
		return response, nil
	}
	var err error
	response.Value, err = json.Marshal(page)
	return response, err
}
