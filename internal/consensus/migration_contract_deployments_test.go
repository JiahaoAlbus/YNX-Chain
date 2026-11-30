package consensus

import (
	"fmt"
	"os"
	"sort"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

func migrationContractProjectionFixture(tb testing.TB, contractCount int) (chain.ConsensusMigrationState, string) {
	tb.Helper()
	source, err := os.ReadFile("../../contracts/devtools/SampleEVMWriteCounter.sol")
	if err != nil {
		tb.Fatal(err)
	}
	owner, err := NativeAddress(deterministicPrivateKey(107).PubKey().SerializeCompressed())
	if err != nil {
		tb.Fatal(err)
	}
	d := chain.NewDevnet(chain.DefaultNetworkConfig("testnet"))
	if _, err := d.Faucet(owner, 1000); err != nil {
		tb.Fatal(err)
	}
	d.ProduceBlock()
	for range contractCount {
		if _, _, err := d.DeployContractWithArgs(owner, "SampleEVMWriteCounter", string(source), []string{"7"}); err != nil {
			tb.Fatal(err)
		}
	}
	d.ProduceBlock()
	migration, err := d.ExportConsensusMigrationState()
	if err != nil || len(migration.ContractMaterials) != 1 || len(migration.Runtime.Contracts) != contractCount {
		tb.Fatalf("expected %d original contracts with real compiler material: %v", contractCount, err)
	}
	return migration, owner
}

func TestMigrationContractDeploymentEvidence(t *testing.T) {
	migration, owner := migrationContractProjectionFixture(t, 2)
	addresses := make([]string, 0, 2)
	for address := range migration.Runtime.Contracts {
		addresses = append(addresses, address)
	}
	sort.Strings(addresses)
	first, second := addresses[0], addresses[1]
	deploy := chain.Transaction{Type: "contract_deploy", From: owner, To: second}
	wrong := deploy
	wrong.From = "0x2222222222222222222222222222222222222222"
	call := deploy
	call.Type = "contract_call"
	for _, tc := range []struct {
		name  string
		later []chain.Transaction
		want  string
	}{
		{"one-per-address", []chain.Transaction{call, deploy}, ""},
		{"missing", []chain.Transaction{call}, "requires exactly one original deployment"},
		{"duplicate", []chain.Transaction{deploy, deploy}, "requires exactly one original deployment"},
		{"wrong-owner", []chain.Transaction{wrong}, "deployment owner differs from source"},
		{"conflict-precedes-count", []chain.Transaction{deploy, deploy, wrong}, "deployment owner differs from source"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			runtime := *migration.Runtime
			runtime.Blocks = []chain.Block{
				{Transactions: []chain.Transaction{{Type: "contract_deploy", From: owner, To: first}}},
				{Transactions: tc.later},
			}
			candidate := migration
			candidate.Runtime = &runtime
			projection, err := migrationContracts(candidate)
			blockers := migrationContractBlockers(candidate)
			if tc.want == "" {
				if err != nil || len(blockers) != 0 || len(projection) != 2 || projection[0].Address != first || projection[1].Address != second ||
					projection[0].SourceAnchor != migration.StateHash || projection[1].SourceAnchor != migration.StateHash ||
					projection[0].AuditHash != bftContractAuditHash(projection[0]) || projection[1].AuditHash != bftContractAuditHash(projection[1]) {
					t.Fatalf("original deployment projection differs: %v, blockers=%v", err, blockers)
				}
				return
			}
			want := "contract " + second + " " + tc.want
			if err == nil || err.Error() != want || projection != nil || len(blockers) != 1 ||
				blockers[0] != (MigrationModuleBlocker{Module: "contracts/" + second, Records: 1, Reason: want}) {
				t.Fatalf("original deployment blocker differs: %v, blockers=%v", err, blockers)
			}
		})
	}
}

func BenchmarkMigrationContractProjection(b *testing.B) {
	for _, count := range []int{1, 64} {
		b.Run(fmt.Sprintf("contracts-%d", count), func(b *testing.B) {
			migration, owner := migrationContractProjectionFixture(b, count)
			// Model a long unrelated transaction history at the real projection
			// boundary without timing fixture generation or signing.
			for range 200 {
				block := chain.Block{Transactions: make([]chain.Transaction, 400)}
				for i := range block.Transactions {
					block.Transactions[i] = chain.Transaction{Type: "transfer", From: owner, To: "0x3333333333333333333333333333333333333333"}
				}
				migration.Runtime.Blocks = append(migration.Runtime.Blocks, block)
			}
			b.ReportAllocs()
			for b.Loop() {
				projection, err := migrationContracts(migration)
				if err != nil || len(projection) != count {
					b.Fatalf("original contract projection failed: %v", err)
				}
			}
		})
	}
}
