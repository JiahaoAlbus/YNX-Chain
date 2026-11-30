package consensus

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestIDEContractNamePageSkipsUnrelatedRows(t *testing.T) {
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
