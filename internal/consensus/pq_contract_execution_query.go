package consensus

import (
	"encoding/json"
	"strings"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	abci "github.com/cometbft/cometbft/abci/types"
)

const PQContractExecutionStatePath = "/ide/pq-execution-state/"

// PQContractExecutionState is the committed node's observation of the fields a
// caller signs. It makes no claim about account authority or transaction inclusion.
type PQContractExecutionState struct {
	Height                    int64  `json:"height,string"`
	AppHash                   string `json:"appHash"`
	NativeGenesisHash         string `json:"nativeGenesisHash"`
	Target                    string `json:"target"`
	Name                      string `json:"name"`
	SourceHash                string `json:"sourceHash"`
	DeployedBytecodeHash      string `json:"deployedBytecodeHash"`
	CompilerConfigHash        string `json:"compilerConfigHash"`
	ExpectedStorageCommitment string `json:"expectedStorageCommitment"`
}

// The query and transaction admission derive the commitment from the same
// complete artifact, including its first-PQ-call anchor and current storage.
// Called under Application.Query's read lock. Only the current committed
// state can produce or reuse a successful observation.
func (a *Application) queryPQContractExecutionState(response *abci.ResponseQuery, req *abci.RequestQuery) bool {
	target, matches := strings.CutPrefix(req.Path, PQContractExecutionStatePath)
	if !matches {
		return false
	}
	state := &a.committed
	if req.Prove || len(req.Data) != 0 || req.Height <= 0 || req.Height != state.Height || !state.Initialized {
		response.Code, response.Log = 1, "PQ contract execution state requires the explicit current committed height without data or proof"
		return true
	}
	if !IsNativeAddress(target) {
		response.Code, response.Log = 1, "canonical PQ contract target is required"
		return true
	}
	if state.AccountPolicy == nil || state.AccountPolicy.EnableAt > uint64(state.Height) {
		response.Code, response.Log = 1, "PQ contract execution state is unavailable before account PQ admission"
		return true
	}
	// Keep just the last successful observation. Repeated reads of the same
	// contract and checkpoint can avoid replaying PQ history and hashing live
	// storage. Pending blocks and consensus execution never use this cache.
	view := a.pqContractObservation.Load()
	if view == nil || view.Target != target || view.Height != state.Height || view.AppHash != state.AppHash {
		artifact, _, err := pqCurrentContractArtifact(state.Contracts, state.LegacyContracts, state.PQHistory, target)
		if err != nil {
			response.Code, response.Log = 1, err.Error()
			return true
		}
		commitment, err := chain.ContractExecutionStateCommitment(artifact)
		if err != nil {
			response.Code, response.Log = 1, err.Error()
			return true
		}
		view = &PQContractExecutionState{
			Height: state.Height, AppHash: state.AppHash, NativeGenesisHash: a.migration.OriginalGenesisHash,
			Target: target, Name: artifact.Name, SourceHash: artifact.SourceHash, DeployedBytecodeHash: artifact.DeployedBytecodeHash,
			CompilerConfigHash: artifact.CompilerConfigHash, ExpectedStorageCommitment: commitment,
		}
		a.pqContractObservation.Store(view)
	}
	response.Key = []byte(target)
	response.Value, _ = json.Marshal(view)
	return true
}
