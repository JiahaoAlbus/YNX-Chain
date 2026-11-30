package bftgateway

import (
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/JiahaoAlbus/YNX-Chain/internal/accountaddress"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
)

func (g *Gateway) handleIDEMutation(w http.ResponseWriter, r *http.Request) {
	if mediaType := strings.ToLower(strings.TrimSpace(strings.Split(r.Header.Get("Content-Type"), ";")[0])); mediaType != "application/json" {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "Content-Type application/json is required"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, consensus.MaxSignedActionSize)
	raw, err := io.ReadAll(r.Body)
	if err != nil {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "signed IDE action exceeds maximum size"})
		return
	}
	tx, err := consensus.DecodeSignedApplicationAction(raw)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	if err := tx.Verify(6423); err != nil {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]string{"error": err.Error()})
		return
	}
	expected := consensus.ActionIDEContractDeploy
	if r.URL.Path == "/ide/execute" {
		expected = consensus.ActionIDEContractCall
	}
	if tx.Action != expected {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "signed IDE action does not match requested route"})
		return
	}
	if _, err := g.broadcastApplicationAction(r.Context(), raw, tx); err != nil {
		var txErr *gatewayTransactionError
		if errors.As(err, &txErr) {
			writeJSON(w, txErr.status, map[string]string{"error": txErr.Error()})
		} else {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		}
		return
	}
	hash := consensus.ApplicationActionHash(raw)
	var receipt consensus.BFTEVMReceipt
	if err := g.queryABCIJSON(r.Context(), "/evm/receipts/"+hash, &receipt); err != nil || consensus.ValidateBFTEVMReceipt(receipt) != nil || receipt.TxHash != hash || receipt.From != tx.Signer || receipt.Action != expected {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "committed IDE receipt evidence mismatch"})
		return
	}
	if expected == consensus.ActionIDEContractDeploy {
		var contract consensus.BFTContract
		if err := g.queryABCIJSON(r.Context(), "/ide/contracts/"+receipt.ContractAddress, &contract); err != nil || contract.Address != receipt.ContractAddress || contract.Deployer != tx.Signer || contract.TxHash != hash {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "committed IDE deployment evidence mismatch"})
			return
		}
		writeJSON(w, http.StatusCreated, map[string]any{"contract": contract, "receipt": receipt, "truthfulStatus": "committed-bft-contract-state"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"receipt": receipt, "truthfulStatus": "committed-bft-contract-state"})
}

func (g *Gateway) handleIDECall(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Address  string  `json:"address"`
		Calldata string  `json:"calldata"`
		Caller   *string `json:"caller"`
	}
	decoder := json.NewDecoder(io.LimitReader(r.Body, 16<<10))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil || decoder.Decode(&struct{}{}) != io.EOF {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "one bounded IDE call JSON object is required"})
		return
	}
	address, validAddress := normalizeIDEContractAddress(input.Address)
	input.Calldata = strings.ToLower(strings.TrimSpace(input.Calldata))
	// Validate the digits without constructing a second calldata string.
	if !validAddress || !isCanonicalEVMHex(strings.TrimPrefix(input.Calldata, "0x"), 4, 4096) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "canonical contract address and bounded calldata are required"})
		return
	}
	var path, caller string
	if input.Caller == nil {
		path = "/ide/call/" + address + "/" + input.Calldata
	} else {
		caller = strings.ToLower(strings.TrimSpace(*input.Caller))
		if !consensus.IsNativeAddress(caller) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "canonical caller address is required"})
			return
		}
		// A caller is simulation context for the same read-only interpreter.
		path = "/ide/call-as/" + address + "/" + caller + "/" + input.Calldata
	}
	var result map[string]any
	if err := g.queryABCIJSON(r.Context(), path, &result); err != nil {
		status, message := http.StatusBadGateway, "IDE call unavailable"
		var queryErr *abciQueryError
		if errors.As(err, &queryErr) && queryErr.code == 1 &&
			(queryErr.log == "IDE contract not found" ||
				strings.HasPrefix(queryErr.log, "bounded IDE call failed: ") ||
				strings.HasPrefix(queryErr.log, "imported static call failed: ")) {
			status, message = http.StatusUnprocessableEntity, queryErr.log
		}
		writeJSON(w, status, map[string]string{"error": message})
		return
	}
	encoded, _ := result["encodedResult"].(string)
	steps, _ := result["opcodeStepCount"].(float64)
	if result["address"] != address || result["runtimeMode"] != chain.BoundedContractRuntimeMode ||
		(caller != "" && result["caller"] != caller) ||
		!isCanonicalEVMData(encoded, 0, 64<<10) || steps < 1 || steps != math.Trunc(steps) {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "ABCI IDE call result mismatch"})
		return
	}
	writeJSON(w, http.StatusOK, result)
}

// normalizeIDEContractAddress accepts copied hexadecimal and YNX addresses
// at the HTTP boundary while leaving the upstream path in canonical form.
func normalizeIDEContractAddress(input string) (string, bool) {
	input = strings.TrimSpace(input)
	address := strings.ToLower(input)
	if strings.HasPrefix(address, accountaddress.HRP+"1") {
		canonical, err := accountaddress.Decode(input)
		return canonical, err == nil
	}
	return address, consensus.IsNativeAddress(address)
}

func (g *Gateway) handleIDEContractList(w http.ResponseWriter, r *http.Request) {
	params, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid IDE contract list query"})
		return
	}
	view := params.Get("view")
	summaryView := view == consensus.IDEContractSummaryView
	if params.Has("view") && view != "full" && !summaryView {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "view must be full or summary"})
		return
	}
	if summaryView || params.Has("limit") || params.Has("after") || params.Has("name") ||
		params.Has("namePrefix") || params.Has("prefix") || params.Has("deployer") || params.Has("includeDeployer") {
		rawAfter := params.Get("after")
		query := consensus.IDEContractPageQuery{Limit: 50}
		if params.Has("includeDeployer") {
			switch params.Get("includeDeployer") {
			case "true":
				query.IncludeDeployer = true
			case "false":
			default:
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "includeDeployer must be true or false"})
				return
			}
		}
		if params.Has("deployer") {
			query.Deployer = strings.ToLower(strings.TrimSpace(params.Get("deployer")))
			if !consensus.IsNativeAddress(query.Deployer) {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "deployer must be a canonical account address"})
				return
			}
		}
		if params.Has("prefix") {
			query.Prefix = strings.ToLower(strings.TrimSpace(params.Get("prefix")))
			if !consensus.IsIDEContractPrefix(query.Prefix) {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "prefix must be 0x followed by 1 to 40 hexadecimal digits"})
				return
			}
		}
		if params.Has("name") {
			query.Name = strings.TrimSpace(params.Get("name"))
			if query.Name == "" || len(query.Name) > consensus.MaxIDEContractNameBytes {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "name must contain between 1 and 64 bytes"})
				return
			}
		}
		if params.Has("namePrefix") {
			query.NamePrefix = strings.TrimSpace(params.Get("namePrefix"))
			if query.NamePrefix == "" || len(query.NamePrefix) > consensus.MaxIDEContractNameBytes {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "namePrefix must contain between 1 and 64 bytes"})
				return
			}
		}
		if params.Has("limit") {
			limit, err := strconv.Atoi(params.Get("limit"))
			if err != nil || limit < 1 || limit > consensus.MaxIDEContractPageSize {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "limit must be between 1 and 100"})
				return
			}
			query.Limit = limit
		}
		if rawAfter != "" {
			after, valid := normalizeIDEContractAddress(rawAfter)
			if !valid {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "after must be a canonical contract address"})
				return
			}
			query.After = after
		}
		g.handleIDEContractPage(w, r, query, summaryView)
		return
	}

	var contracts []consensus.BFTContract
	if err := g.queryABCIJSON(r.Context(), "/ide/contracts", &contracts); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "IDE contract list unavailable"})
		return
	}
	for i, contract := range contracts {
		if !consensus.IsNativeAddress(contract.Address) || (i > 0 && contracts[i-1].Address >= contract.Address) {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "ABCI IDE contract list is invalid"})
			return
		}
	}
	if contracts == nil {
		contracts = []consensus.BFTContract{}
	}
	writeJSON(w, http.StatusOK, contracts)
}

func (g *Gateway) handleIDEContractPage(w http.ResponseWriter, r *http.Request, query consensus.IDEContractPageQuery, summaryView bool) {
	data, _ := json.Marshal(query)
	var page consensus.IDEContractPage
	if err := g.queryABCIJSONWithData(r.Context(), "/ide/contracts", data, &page); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "IDE contract list unavailable"})
		return
	}
	previous := query.After
	includeDeployer := query.IncludeDeployer || query.Deployer != ""
	for _, contract := range page.Contracts {
		if !consensus.IsNativeAddress(contract.Address) || contract.Address <= previous ||
			(query.Name != "" && contract.Name != query.Name) || !strings.HasPrefix(contract.Name, query.NamePrefix) ||
			!strings.HasPrefix(contract.Address, query.Prefix) ||
			(query.Deployer != "" && contract.Deployer != query.Deployer) ||
			(includeDeployer && !consensus.IsNativeAddress(contract.Deployer)) ||
			(!includeDeployer && contract.Deployer != "") {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "ABCI IDE contract page is invalid"})
			return
		}
		previous = contract.Address
	}
	if page.Contracts == nil || len(page.Contracts) > query.Limit ||
		(page.NextAfter != "" && (len(page.Contracts) != query.Limit || page.NextAfter != previous)) {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "ABCI IDE contract page is invalid"})
		return
	}
	if page.NextAfter != "" {
		next := url.Values{"after": {page.NextAfter}, "limit": {strconv.Itoa(query.Limit)}}
		if query.Name != "" {
			next.Set("name", query.Name)
		}
		if query.NamePrefix != "" {
			next.Set("namePrefix", query.NamePrefix)
		}
		if query.Prefix != "" {
			next.Set("prefix", query.Prefix)
		}
		if query.Deployer != "" {
			next.Set("deployer", query.Deployer)
		}
		if query.IncludeDeployer {
			next.Set("includeDeployer", "true")
		}
		if summaryView {
			next.Set("view", consensus.IDEContractSummaryView)
		}
		w.Header().Set("Link", `</ide/contracts?`+next.Encode()+`>; rel="next"`)
	}
	writeJSON(w, http.StatusOK, page)
}

func (g *Gateway) handleIDEContract(w http.ResponseWriter, r *http.Request) {
	address, valid := normalizeIDEContractAddress(r.PathValue("address"))
	if !valid {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "canonical contract address is required"})
		return
	}
	params, err := url.ParseQuery(r.URL.RawQuery)
	view := params.Get("view")
	if err != nil || (params.Has("view") && view != "full" && view != consensus.IDEContractSummaryView) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "view must be full or summary"})
		return
	}
	var contract consensus.BFTContract
	var summary consensus.IDEContractDetailSummary
	var result any = &contract
	var data []byte
	if view == consensus.IDEContractSummaryView {
		result = &summary
		data = []byte(consensus.IDEContractSummaryView)
	}
	if err := g.queryABCIJSONWithData(r.Context(), "/ide/contracts/"+address, data, result); err != nil {
		status, message := http.StatusBadGateway, "IDE contract lookup unavailable"
		var queryErr *abciQueryError
		if errors.As(err, &queryErr) && queryErr.code == 1 && queryErr.log == "IDE contract not found" {
			status, message = http.StatusNotFound, "IDE contract not found"
		}
		writeJSON(w, status, map[string]string{"error": message})
		return
	}
	if view == consensus.IDEContractSummaryView {
		if summary.Address != address || !consensus.IsNativeAddress(summary.Deployer) ||
			summary.Name == "" || summary.RuntimeMode != chain.BoundedContractRuntimeMode ||
			summary.BlockHeight < 0 || summary.LastUpdatedHeight < summary.BlockHeight {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "ABCI IDE contract summary mismatch"})
			return
		}
	} else if contract.Address != address {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "ABCI IDE contract address mismatch"})
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (g *Gateway) handleIDEVerifier(w http.ResponseWriter, r *http.Request) {
	address := strings.ToLower(strings.TrimSpace(r.PathValue("address")))
	if !consensus.IsNativeAddress(address) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "canonical contract address is required"})
		return
	}
	var evidence map[string]any
	if err := g.queryABCIJSON(r.Context(), "/ide/verifier/"+address, &evidence); err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "IDE verifier evidence not found"})
		return
	}
	if evidence["address"] != address || evidence["remotePublicProofStatus"] != "not_claimed" {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "ABCI IDE verifier evidence mismatch"})
		return
	}
	writeJSON(w, http.StatusOK, evidence)
}
