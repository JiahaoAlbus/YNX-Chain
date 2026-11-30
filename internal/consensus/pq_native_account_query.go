package consensus

import (
	"encoding/json"
	"strings"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	abci "github.com/cometbft/cometbft/abci/types"
)

const (
	PQWalletNativeAccountPath            = "/pq-wallet/native-account/v1/"
	MaxPQWalletNativeAccountBytes        = 16 << 10
	PQWalletNativeAccountAbsentCode      = 1
	PQWalletNativeAccountAbsentLog       = "YNX account not found"
	PQWalletNativeAccountCurrentOnlyCode = 1
	PQWalletNativeAccountCurrentOnlyLog  = "native account query supports only exact current committed state"
)

// PQWalletNativeAccountView binds an account's values or absence to the
// identity reported by the same configured ABCI application snapshot.
type PQWalletNativeAccountView struct {
	Identity PQWalletIdentityView `json:"identity"`
	Owner    string               `json:"owner"`
	Balance  *int64               `json:"balance,string"`
	Nonce    *uint64              `json:"nonce,string"`
	Absent   bool                 `json:"absent,omitempty"`
}

// Application.Query holds the committed state read lock for the entire lookup.
func queryPQWalletNativeAccount(response *abci.ResponseQuery, req *abci.RequestQuery, s CommittedState, migration chain.ConsensusMigrationState, bootstrap *ConsensusBootstrap) bool {
	owner, ok := strings.CutPrefix(req.Path, PQWalletNativeAccountPath)
	if !ok {
		return false
	}
	fail := func(reason string) bool {
		response.Code, response.Log = 1, reason
		return true
	}
	if req.Prove || len(req.Data) != 0 || (req.Height != 0 && req.Height != s.Height) {
		response.Code, response.Log = PQWalletNativeAccountCurrentOnlyCode, PQWalletNativeAccountCurrentOnlyLog
		return true
	}
	if !IsNativeAddress(owner) {
		return fail("canonical native account address is required")
	}
	identity, err := committedPQWalletIdentity(s, migration, bootstrap, response.Height)
	if err != nil {
		return fail(err.Error())
	}
	index, ok := accountIndex(s.Accounts, owner)
	view := PQWalletNativeAccountView{Identity: identity, Owner: owner, Absent: !ok}
	if ok {
		account := s.Accounts[index]
		view.Balance, view.Nonce = &account.Balance, &account.Nonce
	}
	raw, err := json.Marshal(view)
	if err != nil || len(raw) > MaxPQWalletNativeAccountBytes {
		return fail("native account snapshot exceeds its complete bound")
	}
	response.Key, response.Value = []byte(owner), raw
	if view.Absent {
		response.Code, response.Log = PQWalletNativeAccountAbsentCode, PQWalletNativeAccountAbsentLog
	}
	return true
}
