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
	// Contracts are sorted by canonical address. The cursor is exclusive.
	start := sort.Search(len(contracts), func(i int) bool {
		return contracts[i].Address > query.After && contracts[i].Address >= query.Prefix
	})
	var indices [MaxIDEContractPageSize]int
	matches := indices[:0:query.Limit]
	var nextAfter string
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
		if len(matches) == query.Limit {
			nextAfter = contracts[matches[len(matches)-1]].Address
			break
		}
		matches = append(matches, i)
	}
	if len(matches) == 0 {
		response.Value = []byte(emptyPageJSON)
		return response, nil
	}
	page := IDEContractPage{Contracts: make([]IDEContractSummary, len(matches)), NextAfter: nextAfter}
	includeDeployer := query.IncludeDeployer || query.Deployer != ""
	for row, index := range matches {
		contract := &contracts[index]
		page.Contracts[row] = IDEContractSummary{Address: contract.Address, Name: contract.Name}
		if includeDeployer {
			page.Contracts[row].Deployer = contract.Deployer
		}
	}
	var err error
	response.Value, err = json.Marshal(page)
	return response, err
}
