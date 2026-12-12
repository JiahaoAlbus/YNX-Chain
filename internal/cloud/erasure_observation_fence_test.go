package cloud

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

type p04EraseResultSyncFailure struct {
	ObjectStore
	service *Service
	calls   *int
}

func (s p04EraseResultSyncFailure) Delete(ctx context.Context, ref, hash string) error {
	*s.calls++
	err := s.ObjectStore.Delete(ctx, ref, hash)
	if err == nil {
		s.service.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC deletion result sync failure") }
	}
	return err
}
func TestP04ErasureObservationUnknownCold(t *testing.T) {
	cfg := p04PrivateHostConfig(t)
	h, err := OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if h != nil {
			p04ClosePrivateHost(t, h)
		}
	}()
	s, _ := h.Service()
	_ = p04File(t, s, p04Owner)
	calls := 0
	s.cfg.ObjectStore = p04EraseResultSyncFailure{ObjectStore: s.cfg.ObjectStore, service: s, calls: &calls}
	_, err = s.EraseProductData(context.Background(), p04Owner, "cloud")
	if !errors.Is(err, errObjectCommitUnknown) || calls != 1 {
		t.Fatal("original result not unknown", err, calls)
	}
	if _, err = s.BlobDeletions(p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("hot deletion list definite", err)
	}
	if _, err = s.DataErasureReceipts(p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("hot receipt definite", err)
	}
	if _, err = s.DataErasureReceipts(p04Other, "cloud"); err != nil {
		t.Fatal("unrelated owner blocked", err)
	}
	p04ClosePrivateHost(t, h)
	h = nil
	h, err = OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	s, _ = h.Service()
	if _, err = s.BlobDeletions(p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("cold deletion list definite", err)
	}
	if _, err = s.DataErasureReceipts(p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("cold receipt definite", err)
	}
	observed, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || observed.Action != "data.erase.result" || observed.Outcome != "COMMITTED" {
		t.Fatal("original reconcile", observed, err)
	}
	receipts, err := s.DataErasureReceipts(p04Owner, "cloud")
	if err != nil || len(receipts) != 1 || receipts[0].CompletedBlobs != 1 || calls != 1 {
		t.Fatal("original changed", receipts, err, calls)
	}
}
func TestP04ErasureReceiptDetached(t *testing.T) {
	s := p04Service(t)
	defer s.Close()
	_ = p04File(t, s, p04Owner)
	receipt, err := s.EraseProductData(context.Background(), p04Owner, "cloud")
	if err != nil {
		t.Fatal(err)
	}
	if len(receipt.Deleted) == 0 || len(receipt.Retained) == 0 {
		t.Fatal("missing fixture fields")
	}
	receipt.Deleted["PUBLIC_TAMPER"] = 42
	receipt.Retained["PUBLIC_TAMPER"] = "modified"
	list, err := s.DataErasureReceipts(p04Owner, "cloud")
	if err != nil || len(list) != 1 {
		t.Fatal(err)
	}
	if _, ok := list[0].Deleted["PUBLIC_TAMPER"]; ok {
		t.Fatal("create return changed original deleted map")
	}
	if _, ok := list[0].Retained["PUBLIC_TAMPER"]; ok {
		t.Fatal("create return changed original retained map")
	}
	list[0].Deleted["PUBLIC_TAMPER"] = 42
	list[0].Retained["PUBLIC_TAMPER"] = "modified"
	next, err := s.DataErasureReceipts(p04Owner, "cloud")
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := next[0].Deleted["PUBLIC_TAMPER"]; ok {
		t.Fatal("list return changed original deleted map")
	}
	if _, ok := next[0].Retained["PUBLIC_TAMPER"]; ok {
		t.Fatal("list return changed original retained map")
	}
}

func TestP04ErasureObservationRetryHTTP(t *testing.T) {
	cfg := p04PrivateHostConfig(t)
	cfg.Cloud.WalletVerifier = acceptWallet{}
	h, err := OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if h != nil {
			p04ClosePrivateHost(t, h)
		}
	}()
	s, _ := h.Service()
	obj := p04File(t, s, p04Owner)
	envelope := testWalletEnvelope(t, s, "cloud", "PUBLIC_DELETE_READ", []string{"files.write"})
	envelope.WalletApproval.Account = p04Owner
	challenge, err := s.CreateWalletChallenge(envelope.AuthorizationRequest, envelope.WalletApproval)
	if err != nil {
		t.Fatal(err)
	}
	envelope.GatewayCompletion.Challenge = challenge
	token, _, err := s.CreateSession(context.Background(), envelope)
	if err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	body := []byte("PUBLIC_ORPHAN")
	hash := hashBytes(body)
	ref, err := s.putObjectBlob(context.Background(), p04Owner, "cloud", hash, body)
	if err == nil {
		s.state.BlobDeletions["PUBLIC-deletion"] = BlobDeletion{ID: "PUBLIC-deletion", Product: "cloud", Owner: p04Owner, Hash: hash, Ref: ref, Status: "pending"}
		err = s.persist("PUBLIC.deletion.fixture", p04Owner, obj.ID, nil)
	}
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	calls := 0
	s.cfg.ObjectStore = p04EraseResultSyncFailure{ObjectStore: s.cfg.ObjectStore, service: s, calls: &calls}
	if _, err = s.RetryBlobDeletion(context.Background(), p04Owner, "cloud", "PUBLIC-deletion"); !errors.Is(err, errObjectCommitUnknown) || calls != 1 {
		t.Fatal("retry not unknown", err, calls)
	}
	if _, err = s.Audit(p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("unknown retry audit definite", err)
	}
	if _, _, err = s.ExportOwnedData(context.Background(), p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("unknown retry export definite", err)
	}
	if _, err = s.BlobDeletions(p04Other, "cloud"); err != nil {
		t.Fatal("unrelated deletion list blocked", err)
	}
	handler, _ := h.Handler()
	server := httptest.NewServer(handler)
	defer server.Close()
	get := func() int {
		r, e := http.NewRequest(http.MethodGet, server.URL+"/api/v1/deletions", nil)
		if e != nil {
			t.Fatal(e)
		}
		r.Header.Set("Authorization", "Bearer "+token)
		response, e := server.Client().Do(r)
		if e != nil {
			t.Fatal(e)
		}
		_ = response.Body.Close()
		return response.StatusCode
	}
	if got := get(); got != 503 {
		t.Fatal("HTTP claimed original result", got)
	}
	server.Close()
	p04ClosePrivateHost(t, h)
	h = nil
	h, err = OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	s, _ = h.Service()
	if _, err = s.BlobDeletions(p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("cold original definite", err)
	}
	result, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || result.Action != "blob.delete.retry" || result.Outcome != "COMMITTED" {
		t.Fatal("original reconcile", result, err)
	}
	list, err := s.BlobDeletions(p04Owner, "cloud")
	if err != nil || len(list) != 1 || list[0].Status != "completed" || calls != 1 {
		t.Fatal("original retry changed", list, err, calls)
	}
	if _, err = s.Audit(p04Owner, "cloud"); err != nil {
		t.Fatal("reconciled audit unavailable", err)
	}
}
