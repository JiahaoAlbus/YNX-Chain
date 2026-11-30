package consensus

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	abci "github.com/cometbft/cometbft/abci/types"
)

func TestIDEContractNamePageSkipsUnrelatedRows(t *testing.T) {
	t.Run("maximum-page-boundary", func(t *testing.T) {
		const height = 23
		owner := fmt.Sprintf("0x%040x", 1)
		records := make([]BFTContract, 0, 205)
		all := make([]IDEContractSummary, 0, 102)
		for i := 1; i <= cap(records); i++ {
			record := BFTContract{Address: fmt.Sprintf("0x%040x", i), Name: "Other", Deployer: owner}
			if i%2 == 0 {
				record.Name = "Counter"
				all = append(all, IDEContractSummary{Address: record.Address, Name: record.Name, Deployer: owner})
			}
			records = append(records, record)
		}
		app := &Application{committed: CommittedState{Height: height, Contracts: records}}
		query := IDEContractPageQuery{
			Limit: MaxIDEContractPageSize, Name: "Counter", NamePrefix: "Count", Prefix: "0x0", Deployer: owner,
		}
		for _, test := range []struct {
			name  string
			count int
			after string
			want  IDEContractPage
		}{
			{"full-with-next", 205, "", IDEContractPage{Contracts: all[:100], NextAfter: all[99].Address}},
			{"full-with-no-match-after", 201, "", IDEContractPage{Contracts: all[:100]}},
			{"remainder", 205, all[99].Address, IDEContractPage{Contracts: all[100:]}},
			{"empty-after-last-match", 205, all[101].Address, IDEContractPage{Contracts: []IDEContractSummary{}}},
		} {
			t.Run(test.name, func(t *testing.T) {
				app.committed.Contracts = records[:test.count]
				query.After = test.after
				data, err := json.Marshal(query)
				if err != nil {
					t.Fatal(err)
				}
				want, err := json.Marshal(test.want)
				if err != nil {
					t.Fatal(err)
				}
				got, err := app.Query(context.Background(), &abci.RequestQuery{Path: "/ide/contracts", Data: data})
				if err != nil || got.Code != 0 || got.Height != height || string(got.Value) != string(want) {
					t.Fatalf("committed catalog page differs: %v (%v), want %s", got, err, want)
				}
			})
		}
	})

	address := func(last string) string { return "0x" + strings.Repeat("0", 39) + last }
	contracts := []BFTContract{
		{Address: address("1"), Name: "Other"},
		{Address: address("2"), Name: "Counter"},
		{Address: address("3"), Name: "Other"},
		{Address: address("4"), Name: "Counter"},
		{Address: address("5"), Name: "Other"},
		{Address: "0x1" + strings.Repeat("0", 39), Name: "Counter"},
	}
	query := IDEContractPageQuery{Limit: 1, Name: "Counter", Prefix: "0x0"}
	for _, want := range []struct{ address, next string }{
		{address("2"), address("2")},
		{address("4"), ""},
	} {
		data, err := json.Marshal(query)
		if err != nil {
			t.Fatal(err)
		}
		response, err := queryIDEContractPage(20, contracts, data)
		var page IDEContractPage
		if err != nil || response.Code != 0 || response.Height != 20 || json.Unmarshal(response.Value, &page) != nil ||
			len(page.Contracts) != 1 || page.Contracts[0].Address != want.address || page.Contracts[0].Name != query.Name ||
			page.NextAfter != want.next {
			t.Fatalf("page after %q: %v (%v)", query.After, response, err)
		}
		query.After = page.NextAfter
	}
	t.Run("full-address-prefix-with-large-page", func(t *testing.T) {
		query := IDEContractPageQuery{Limit: 50, Prefix: address("2"), Name: "Counter"}
		for _, test := range []struct{ after, want string }{
			{"", `{"contracts":[{"address":"` + address("2") + `","name":"Counter"}]}`},
			{address("1"), `{"contracts":[{"address":"` + address("2") + `","name":"Counter"}]}`},
			{address("2"), `{"contracts":[]}`},
			{address("3"), `{"contracts":[]}`},
		} {
			query.After = test.after
			data, err := json.Marshal(query)
			if err != nil {
				t.Fatal(err)
			}
			response, err := queryIDEContractPage(20, contracts, data)
			if err != nil || response.Code != 0 || response.Height != 20 || string(response.Value) != test.want {
				t.Fatalf("prefix %q after %q returned %v (%v)", query.Prefix, query.After, response, err)
			}
		}
	})
	t.Run("empty-page-payload-ownership", func(t *testing.T) {
		const empty = `{"contracts":[]}`
		for _, test := range []struct {
			name  string
			query IDEContractPageQuery
		}{
			{"missing-address-prefix", IDEContractPageQuery{Limit: 50, Prefix: "0xff"}},
			{"missing-name", IDEContractPageQuery{Limit: 50, Name: "MissingName"}},
			{"disjoint-filters", IDEContractPageQuery{Limit: 50, Name: "Counter", NamePrefix: "Other"}},
			{"cursor-exhausted", IDEContractPageQuery{Limit: 50, After: contracts[len(contracts)-1].Address}},
		} {
			t.Run(test.name, func(t *testing.T) {
				data, err := json.Marshal(test.query)
				if err != nil {
					t.Fatal(err)
				}
				first, err := queryIDEContractPage(20, contracts, data)
				if err != nil || first.Code != 0 || first.Height != 20 || string(first.Value) != empty {
					t.Fatalf("first empty page: %v (%v)", first, err)
				}
				first.Value[0] = '!'
				second, err := queryIDEContractPage(20, contracts, data)
				if err != nil || second.Code != 0 || second.Height != 20 || string(second.Value) != empty {
					t.Fatalf("subsequent empty page: %v (%v)", second, err)
				}
			})
		}
	})
}

func TestIDEContractDeployerPageSkipsUnrelatedRows(t *testing.T) {
	address := func(last string) string { return "0x" + strings.Repeat("0", 39) + last }
	deployer, other := address("a"), address("b")
	contracts := []BFTContract{
		{Address: address("1"), Name: "Counter", Deployer: other},
		{Address: address("2"), Name: "Counter", Deployer: deployer},
		{Address: address("3"), Name: "Other", Deployer: deployer},
		{Address: address("4"), Name: "Counter", Deployer: deployer},
		{Address: address("5"), Name: "Counter", Deployer: other},
		{Address: "0x1" + strings.Repeat("0", 39), Name: "Counter", Deployer: deployer},
	}
	query := IDEContractPageQuery{Limit: 1, Name: "Counter", Prefix: "0x0", Deployer: deployer}
	for _, want := range []struct{ address, next string }{
		{address("2"), address("2")},
		{address("4"), ""},
	} {
		data, err := json.Marshal(query)
		if err != nil {
			t.Fatal(err)
		}
		response, err := queryIDEContractPage(20, contracts, data)
		var page IDEContractPage
		if err != nil || response.Code != 0 || response.Height != 20 || json.Unmarshal(response.Value, &page) != nil ||
			len(page.Contracts) != 1 || page.Contracts[0] != (IDEContractSummary{Address: want.address, Name: query.Name, Deployer: deployer}) ||
			page.NextAfter != want.next {
			t.Fatalf("page after %q: %v (%v)", query.After, response, err)
		}
		query.After = page.NextAfter
	}
	response, err := queryIDEContractPage(20, contracts, []byte(`{"limit":1,"deployer":"invalid"}`))
	if err != nil || response.Code != 1 || response.Log != "invalid IDE contract page query" {
		t.Fatalf("invalid deployer returned %v (%v)", response, err)
	}
}

func TestIDEContractNamePrefixPageSkipsUnrelatedRows(t *testing.T) {
	address := func(last string) string { return "0x" + strings.Repeat("0", 39) + last }
	contracts := []BFTContract{
		{Address: address("1"), Name: "counter"},
		{Address: address("2"), Name: "Counter"},
		{Address: address("3"), Name: "OtherCounter"},
		{Address: address("4"), Name: "CounterV2"},
		{Address: address("5"), Name: "Unrelated"},
	}
	query := IDEContractPageQuery{Limit: 1, NamePrefix: "Count"}
	for _, want := range []struct{ address, name, next string }{
		{address("2"), "Counter", address("2")},
		{address("4"), "CounterV2", ""},
	} {
		data, err := json.Marshal(query)
		if err != nil {
			t.Fatal(err)
		}
		response, err := queryIDEContractPage(20, contracts, data)
		var page IDEContractPage
		if err != nil || response.Code != 0 || response.Height != 20 || json.Unmarshal(response.Value, &page) != nil ||
			len(page.Contracts) != 1 || page.Contracts[0] != (IDEContractSummary{Address: want.address, Name: want.name}) ||
			page.NextAfter != want.next {
			t.Fatalf("page after %q: %v (%v)", query.After, response, err)
		}
		query.After = page.NextAfter
	}
	escapedName := strings.Repeat("<", MaxIDEContractNameBytes)
	escapedQuery, err := json.Marshal(IDEContractPageQuery{
		Limit: 1, After: address("1"), Name: escapedName, NamePrefix: escapedName,
		Prefix: address("2"), Deployer: address("a"), IncludeDeployer: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	response, err := queryIDEContractPage(20, []BFTContract{
		{Address: address("2"), Name: escapedName, Deployer: address("a")},
	}, escapedQuery)
	var escapedPage IDEContractPage
	if err != nil || response.Code != 0 || json.Unmarshal(response.Value, &escapedPage) != nil ||
		len(escapedPage.Contracts) != 1 || escapedPage.Contracts[0].Name != escapedName {
		t.Fatalf("maximum-length escaped filters returned %v (%v)", response, err)
	}
	response, err = queryIDEContractPage(20, contracts, []byte(`{"limit":1,"name":"OtherCounter","namePrefix":"Count"}`))
	if err != nil || response.Code != 0 || string(response.Value) != `{"contracts":[]}` {
		t.Fatalf("incompatible name filters returned %v (%v)", response, err)
	}
}
