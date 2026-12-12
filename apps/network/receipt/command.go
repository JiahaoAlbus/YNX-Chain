package receipt

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch"
)

const (
	// PQCommandRequestVersion identifies the original CORE offline input.
	PQCommandRequestVersion = "YNX-CONSENSUS-TRANSACTION-PROOF-VERIFY-REQUEST/v1"
	pqCommandResultVersion  = "YNX-CONSENSUS-TRANSACTION-PROOF-VERIFY-RESULT/v1"
)

// PQCommandVerifier consumes the original CORE command's pinned host context.
// Only local startup configuration selects executable/context; HTTP proof data
// supplies neither paths, target, clock nor authority. All consensus parsing,
// source recovery and cryptography remain in the original command.
type PQCommandVerifier struct {
	mu                                       sync.RWMutex
	dir, executable, contextPath, contextPin string
	executableInfo                           os.FileInfo
	expected                                 json.RawMessage
	target                                   struct {
		TransactionHash string `json:"transactionHash"`
		NativeWireHash  string `json:"nativeWireHash"`
		Index           string `json:"index"`
		TransactionType string `json:"transactionType"`
		NativeWire      []byte `json:"nativeWire"`
		Block           struct {
			HeaderHeight string `json:"headerHeight"`
		} `json:"block"`
	}
	life    context.Context
	cancel  context.CancelFunc
	closed  bool
	members map[string]uint32
}

// OpenPQCommandVerifier captures immutable private copies of exactly pinned
// public bytes. The context's original source paths stay unchanged and CORE
// validates their own hashes/authority at every invocation. No successful proof
// is implied by configuring this bridge.
func OpenPQCommandVerifier(executable, executablePin, hostContext, contextPin string) (*PQCommandVerifier, error) {
	code, err := pinnedPublicFile(executable, executablePin, 256<<20)
	if err != nil {
		return nil, err
	}
	raw, err := pinnedPublicFile(hostContext, contextPin, 16<<20)
	if err != nil {
		return nil, err
	}
	var doc struct {
		Version  string          `json:"version"`
		Expected json.RawMessage `json:"expectedTransaction"`
	}
	if json.Unmarshal(raw, &doc) != nil || doc.Version != "YNX-CONSENSUS-TRANSACTION-PROOF-TRUST/v1" || len(doc.Expected) == 0 {
		return nil, errors.New("original transaction trust context required")
	}
	v := &PQCommandVerifier{expected: doc.Expected, contextPin: contextPin}
	if json.Unmarshal(doc.Expected, &v.target) != nil {
		return nil, errors.New("missing pinned transaction target")
	}
	for _, h := range []string{v.target.TransactionHash, v.target.NativeWireHash} {
		if _, err := hashBytes(h); err != nil {
			return nil, errors.New("invalid pinned target hash")
		}
	}
	v.members = map[string]uint32{}
	if v.target.TransactionType == consensus.PQWholeType {
		whole, err := ynxbatch.DecodeWhole(v.target.NativeWire)
		if err != nil {
			return nil, errors.New("invalid pinned original Whole")
		}
		for i := range whole.Messages {
			hash, err := chain.PQBatchTransactionHash("0x"+hex.EncodeToString(mustHash(v.target.NativeWireHash)), uint32(i))
			if err != nil {
				return nil, err
			}
			decoded, err := hashBytes(hash)
			if err != nil {
				return nil, err
			}
			v.members[hex.EncodeToString(decoded)] = uint32(i)
		}
	}
	dir, err := os.MkdirTemp("", "ynx-network-proof-")
	if err != nil {
		return nil, err
	}
	canonical, err := filepath.EvalSymlinks(dir)
	if err != nil {
		os.RemoveAll(dir)
		return nil, err
	}
	v.dir = canonical
	ok := false
	defer func() {
		if !ok {
			os.RemoveAll(v.dir)
		}
	}()
	v.executable = filepath.Join(v.dir, "original-proof-verifier")
	v.contextPath = filepath.Join(v.dir, "host-context.json")
	if err = os.WriteFile(v.executable, code, 0500); err != nil {
		return nil, err
	}
	v.executableInfo, err = os.Lstat(v.executable)
	if err != nil {
		return nil, err
	}
	if err = os.WriteFile(v.contextPath, raw, 0400); err != nil {
		return nil, err
	}
	v.life, v.cancel = context.WithCancel(context.Background())
	ok = true
	return v, nil
}

func (v *PQCommandVerifier) Close() error {
	v.cancel()
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.closed {
		return nil
	}
	v.closed = true
	return os.RemoveAll(v.dir)
}

type proofOutput struct {
	buf      bytes.Buffer
	cancel   context.CancelFunc
	exceeded bool
}

func (b *proofOutput) Write(p []byte) (int, error) {
	if len(p) > 4<<20-b.buf.Len() {
		b.exceeded = true
		b.cancel()
		return 0, errors.New("original proof output bound")
	}
	return b.buf.Write(p)
}

func (v *PQCommandVerifier) sameCapturedExecutable() bool {
	info, err := os.Lstat(v.executable)
	captured := v.executableInfo
	return err == nil && captured != nil && info.Mode().IsRegular() &&
		os.SameFile(captured, info) && captured.Mode() == info.Mode() &&
		captured.Size() == info.Size() && captured.ModTime().Equal(info.ModTime())
}

// Only the original transaction command's exact v1 failure envelope can
// supply a diagnosis. Never return its error text or inspect collector data
// for these codes.
func pqCommandFailure(raw []byte) (reason, detail string) {
	if len(raw) > 4096 || !utf8.Valid(raw) {
		return "", ""
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	if t, err := dec.Token(); err != nil || t != json.Delim('{') {
		return "", ""
	}
	fields := make(map[string]string, 3)
	for dec.More() {
		t, err := dec.Token()
		if err != nil || (t != "version" && t != "code" && t != "error") {
			return "", ""
		}
		name := t.(string)
		if _, duplicate := fields[name]; duplicate {
			return "", ""
		}
		var value string
		if dec.Decode(&value) != nil || value == "" || len(value) > 512 {
			return "", ""
		}
		fields[name] = value
	}
	if t, err := dec.Token(); err != nil || t != json.Delim('}') {
		return "", ""
	}
	if _, err := dec.Token(); err != io.EOF || len(fields) != 3 || fields["version"] != pqCommandResultVersion {
		return "", ""
	}

	switch fields["code"] {
	case "PROOF_REJECTED":
		if fields["error"] == "expired_trust: trusted header has expired at the independently supplied local time" {
			return "EXPIRED", "独立检查点已过信任期。请通过独立可信渠道取得新的原 CORE 信任上下文和 SHA-256，再重新配置并核验。"
		}
	case "TRUST_CONTEXT_INVALID":
		switch fields["error"] {
		case "independently pinned transaction trust context did not validate":
			return "TRUST_CONTEXT_INVALID", "原 CORE 拒绝了信任上下文。请核对原文件和通过独立可信渠道取得的 SHA-256，再重新配置。"
		case "local verifier clock is unavailable":
			return "TRUST_CLOCK_UNAVAILABLE", "无法获取本机核验时间。请恢复正确的系统时间后再核验。"
		}
	case "TRUST_SOURCE_INVALID":
		if fields["error"] == "original committed source or independently pinned trusted light block did not validate" {
			return "TRUST_SOURCE_INVALID", "信任上下文引用的原 CORE 公共材料未通过检查。请恢复原文件，或取得新的完整材料与独立 SHA-256。"
		}
	case "INVALID_REQUEST":
		switch fields["error"] {
		case "transaction proof request read failed or exceeded its bound",
			"unsupported or non-strict transaction proof request",
			"invalid original transaction and adjacent header coordinates",
			"transaction target differs from independently pinned invocation target",
			"invalid complete raw Comet transaction proof transport":
			return "INVALID_PROOF_REQUEST", "原 CORE 无法读取这份交易证明。请重新取得与当前交易和独立上下文匹配的完整原证明。"
		}
	}
	return "", ""
}

// Caller holds mu. Both collector paths consume the same immutable target.
func (v *PQCommandVerifier) matchesCollectorTargetLocked(observed pqCollector) bool {
	return strconv.FormatUint(observed.ExecutionHeight, 10) == v.target.Block.HeaderHeight &&
		observed.CometIndex != nil && strconv.FormatUint(uint64(*observed.CometIndex), 10) == v.target.Index &&
		samePQHash(observed.ABCITransactionHash, mustHash(v.target.TransactionHash)) &&
		samePQHash(observed.NativeTransactionHash, mustHash(v.target.NativeWireHash))
}

func (v *PQCommandVerifier) Verify(ctx context.Context, txID string, raw []byte) PQProofView {
	return v.verify(ctx, txID, raw, false)
}

// VerifyOriginalRequest consumes the original offline request with the same
// locally pinned context and executable as the collector path. CORE checks
// its expected statement against that context, without trusting stdin.
func (v *PQCommandVerifier) VerifyOriginalRequest(ctx context.Context, txID string, raw []byte) PQProofView {
	return v.verify(ctx, txID, raw, true)
}

func (v *PQCommandVerifier) verify(ctx context.Context, txID string, raw []byte, originalRequest bool) PQProofView {
	out := PQProofView{ProofView: ProofView{Level: RPCOnly, TxID: txID}, StateScope: "transaction-result-only"}
	fail := func(reason, detail string) PQProofView { out.Reason = reason; out.Detail = detail; return out }
	var observed pqCollector
	if originalRequest {
		out.Source = "original-core-proof-file"
		if len(raw) == 0 || len(raw) > MaxPQNetworkReceiptBytes || !utf8.Valid(raw) {
			return fail("BAD_PROOF", "原 CORE 证明文件不符合输入上限或编码要求。")
		}
	} else {
		var err error
		observed, err = decodePQCollector(raw)
		if err != nil {
			return fail("BAD_PROOF", "原 PQ 收集器传输格式无效。")
		}
		out.Source = observed.Source
	}
	if v == nil {
		return fail("NOT_SUPPLIED", "尚未配置独立信任。请在 Network 原生 App 中配置原 CORE 公共信任上下文和通过独立可信渠道取得的 SHA-256。")
	}
	v.mu.RLock()
	defer v.mu.RUnlock()
	if v.closed {
		return fail("REVOKED", "本机原生证明通道已关闭。")
	}
	requested, err := hashBytes(txID)
	selected, isMember := v.members[hex.EncodeToString(requested)]
	if err != nil || (!isMember && !samePQHash(v.target.TransactionHash, requested) && !samePQHash(v.target.NativeWireHash, requested)) {
		return fail("BAD_PROOF", "交易与独立信任上下文固定的目标不符。")
	}
	if isMember {
		out.RequestedMember = strconv.FormatUint(uint64(selected), 10)
	}
	input := raw
	if !originalRequest {
		if !v.matchesCollectorTargetLocked(observed) {
			return fail("BAD_PROOF", "收集器观测目标与独立固定的交易位置不符。")
		}
		if len(observed.Proof) == 0 {
			return fail("NOT_SUPPLIED", "收集器尚未提供原生证明。")
		}
		input, err = json.Marshal(struct {
			Version  string          `json:"version"`
			Expected json.RawMessage `json:"expected"`
			Proof    json.RawMessage `json:"proof"`
		}{PQCommandRequestVersion, v.expected, observed.Proof})
		if err != nil {
			return fail("BAD_PROOF", "证明编码无效。")
		}
	}
	run, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	stop := context.AfterFunc(v.life, cancel)
	defer stop()
	if !v.sameCapturedExecutable() {
		return fail("BAD_PROOF", "本机捕获的原 CORE 核验程序已变化。")
	}
	cmd := exec.CommandContext(run, v.executable, "--trust-context", v.contextPath, "--trust-context-sha256", v.contextPin)
	cmd.Stdin = bytes.NewReader(input)
	cmd.Stderr = io.Discard
	cmd.WaitDelay = time.Second
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return fail("BAD_PROOF", "原 CORE 证明输出通道不可用。")
	}
	if err = cmd.Start(); err != nil {
		if run.Err() != nil || v.life.Err() != nil {
			return fail("CANCELLED", "原生证明调用已取消或超时。")
		}
		return fail("BAD_PROOF", "本机原 CORE 核验程序无法启动。")
	}
	// Read to EOF before Wait. An exit-1 status alone cannot distinguish a
	// complete reply from a valid prefix cut off by process/pipe cleanup.
	closeOutput := context.AfterFunc(run, func() { _ = stdout.Close() })
	output := &proofOutput{cancel: cancel}
	_, outputErr := io.Copy(output, stdout)
	closeOutput()
	err = cmd.Wait()
	if output.exceeded {
		return fail("BAD_PROOF", "原 CORE 输出超过本次核验上限。")
	}
	if run.Err() != nil || v.life.Err() != nil {
		return fail("CANCELLED", "原生证明调用已取消或超时。")
	}
	if outputErr != nil {
		return fail("BAD_PROOF", "未能完整读取原 CORE 核验结果。")
	}
	if !v.sameCapturedExecutable() {
		return fail("BAD_PROOF", "本机捕获的原 CORE 核验程序已变化。")
	}
	if err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) && exit.ExitCode() == 1 {
			if reason, detail := pqCommandFailure(output.buf.Bytes()); reason != "" {
				return fail(reason, detail)
			}
		}
		return fail("BAD_PROOF", "原 CORE 拒绝本次证明或独立信任材料。")
	}
	var reply struct {
		Version string                              `json:"version"`
		Code    string                              `json:"code"`
		Result  *consensus.PQTransactionProofResult `json:"result"`
	}
	if json.Unmarshal(output.buf.Bytes(), &reply) != nil || reply.Version != pqCommandResultVersion || reply.Result == nil {
		return fail("BAD_PROOF", "原 CORE 返回格式无效。")
	}
	r := reply.Result
	validCode := (reply.Code == "VERIFIED_TRANSACTION_DATA" && r.Outcome == "succeeded") || (reply.Code == "VERIFIED_TRANSACTION_REJECTED_DATA" && r.Outcome == "rejected") || (reply.Code == "VERIFIED_TRANSACTION_PARTIAL_DATA" && r.Outcome == "partial")
	if !validCode || !r.Included || !r.Finalized || r.NativeGrant || r.Classification != "data" || strconv.FormatInt(r.Height, 10) != v.target.Block.HeaderHeight || strconv.FormatInt(r.Index, 10) != v.target.Index || !samePQHash(r.TransactionHash, mustHash(v.target.TransactionHash)) || !samePQHash(r.NativeWireHash, mustHash(v.target.NativeWireHash)) {
		return fail("BAD_PROOF", "原 CORE 未返回绑定交易的真实证明结果。")
	}
	if run.Err() != nil || v.life.Err() != nil {
		return fail("CANCELLED", "原生证明已取消。")
	}
	out.Height = v.target.Block.HeaderHeight
	out.ABCIResultVerified = true
	out.ExecutionOutcome = r.Outcome
	out.ABCIExecutionCode = strconv.FormatUint(uint64(r.ExecutionCode), 10)
	if isMember {
		for _, member := range r.BatchResults {
			if member.Index == selected {
				if member.Outcome == "admitted" && !samePQHash(member.TransactionHash, requested) {
					return fail("BAD_PROOF", "原生结果中的成员与请求不符。")
				}
				out.SelectedMemberResultVerified = true
				out.SelectedMemberOutcome = member.Outcome
				break
			}
		}
	}
	out.Level = InclusionVerified
	return fail("STATE_NOT_PROVEN", "原 CORE 已验证交易包含和确定性执行结果；未验证资金、账户或发票状态。")
}

// CollectorPath selects the fixed Core collector for the pinned transaction.
// A selected member resolves to its Whole; typed actions use their own route.
func (v *PQCommandVerifier) CollectorPath(txID string) (string, error) {
	if v == nil {
		return "/txs/" + url.PathEscape(txID) + "/pq-finality-proof", nil
	}
	v.mu.RLock()
	defer v.mu.RUnlock()
	if v.closed {
		return "", errors.New("proof host closed")
	}
	hash, err := hashBytes(txID)
	if err != nil {
		return "", err
	}
	_, member := v.members[hex.EncodeToString(hash)]
	if !member && !samePQHash(v.target.TransactionHash, hash) && !samePQHash(v.target.NativeWireHash, hash) {
		return "", errors.New("transaction not configured in pinned host context")
	}
	suffix := "/pq-finality-proof"
	if v.target.TransactionType == consensus.PQActionType {
		suffix = "/pq-action-finality-proof"
	}
	return "/txs/0x" + hex.EncodeToString(mustHash(v.target.TransactionHash)) + suffix, nil
}

func mustHash(s string) []byte { h, _ := hashBytes(s); return h }
