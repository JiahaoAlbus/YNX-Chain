package commerce

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/securelink"
)

// Controlled Store/Source/session only: this checks the first-response
// comparison, not a production Auth holder or remote review lifetime.
func TestShopSessionInventoryV4InvoiceSnapshotRejectsChangedOrderOrSource(t *testing.T) {
	s, buyer, order, data := publicSourceInvoiceRecord(t)
	service := &OriginalShopInvoiceReadService{store: s}
	authority := &publicInvoiceReadAuthority{}
	held := &publicInvoiceReadHold{owner: authority}
	session := &OriginalShopSession{store: s, domain: &originalShopSessionDomain{}, deadline: time.Now().Add(time.Minute)}
	scope := originalShopInvoiceReadScope{actor: buyer, role: "buyer", storeID: order.StoreID}
	projection, err := s.Order(buyer, "buyer", order.ID)
	if err != nil {
		t.Fatal(err)
	}
	token, err := buyerOrderReviewToken(projection)
	if err != nil {
		t.Fatal(err)
	}
	encoded, err := json.Marshal(data)
	if err != nil {
		t.Fatal(err)
	}
	check := func() error {
		return service.currentInvoiceSnapshot(context.Background(), held, session, scope, order.ID, token, encoded)
	}
	if err := check(); err != nil {
		t.Fatalf("original snapshot rejected: %v", err)
	}
	s.mu.Lock()
	changed := s.s.Orders[order.ID]
	changed.Address.Line1 = "PUBLIC changed address"
	s.s.Orders[order.ID] = changed
	s.mu.Unlock()
	if !errors.Is(check(), ErrConflict) {
		t.Fatal("changed original order passed first-write fence")
	}
	s.mu.Lock()
	s.s.Orders[order.ID] = order
	for id, effect := range s.s.BusinessEffects {
		if effect.Kind != "pay.native-create" || effect.Target != order.ID {
			continue
		}
		var input nativeInvoiceInput
		if err := json.Unmarshal(effect.Input, &input); err != nil {
			s.mu.Unlock()
			t.Fatal(err)
		}
		input.Request.AmountAtoms = "123"
		effect.Input, err = json.Marshal(input)
		if err != nil {
			s.mu.Unlock()
			t.Fatal(err)
		}
		s.s.BusinessEffects[id] = effect
	}
	s.mu.Unlock()
	if !errors.Is(check(), ErrConflict) {
		t.Fatal("changed original Source data passed first-write fence")
	}
	authority.retired.Store(true)
	if check() == nil {
		t.Fatal("retired original Source passed first-write fence")
	}
}

func TestShopSessionInventoryV4ResponseOwnerChecksCapturedInvoiceSnapshot(t *testing.T) {
	s, verified, ctx, buyer := publicShopSessionFixture(t, "buyer")
	_, merchant := actor(t, 9)
	store, product := setupCatalog(t, s, merchant, 4)
	order, err := s.CreateOrder(buyer, orderInput(store, product, "PUBLIC-v4-snapshot-order"))
	if err != nil {
		t.Fatal(err)
	}
	data, err := nativeInvoiceRequestDATA(order, publicNativePriceDATA())
	if err != nil {
		t.Fatal(err)
	}
	input, err := json.Marshal(nativeInvoiceInput{Order: cloneOrder(order), Origin: "https://public.invalid", Request: data})
	if err != nil {
		t.Fatal(err)
	}
	id := effectDigest(buyer, "buyer", "pay.native-create", order.ID, "PUBLIC-original")
	s.s.BusinessEffects[id] = BusinessEffect{ID: id, Actor: buyer, Role: "buyer", Kind: "pay.native-create", Target: order.ID, Input: input}
	session := observeCaptureShopSession(t, s, verified, ctx)
	authority := &publicInvoiceReadAuthority{}
	held := &publicInvoiceReadHold{owner: authority}
	service := &OriginalShopInvoiceReadService{store: s, children: map[uint64]originalShopInvoiceReadHold{1: held}}
	scope := originalShopInvoiceReadScope{actor: buyer, role: "buyer", storeID: store.ID}
	projection, err := s.Order(buyer, "buyer", order.ID)
	if err != nil {
		t.Fatal(err)
	}
	token, err := buyerOrderReviewToken(projection)
	if err != nil {
		t.Fatal(err)
	}
	encoded, err := json.Marshal(data)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("GET", "/", nil)
	owner := &shopV4ResponseOwner{service: service, request: req, childID: 1, held: held, session: session, product: "shop.order", order: order.ID,
		currentSnapshot: func(ctx context.Context) error {
			return service.currentInvoiceSnapshot(ctx, held, session, scope, order.ID, token, encoded)
		}}
	if err := owner.Current(req); err != nil {
		t.Fatalf("original owner rejected: %v", err)
	}
	s.mu.Lock()
	changed := s.s.Orders[order.ID]
	changed.Address.Line1 = "PUBLIC changed"
	s.s.Orders[order.ID] = changed
	s.mu.Unlock()
	if err := owner.Current(req); !errors.Is(err, ErrConflict) {
		t.Fatalf("owner accepted changed order: %v", err)
	}
	if owner.PhysicalClosed() || held.closes.Load() != 0 {
		t.Fatal("comparison released original holders")
	}
	if err := owner.Close(); err != nil {
		t.Fatal(err)
	}
	if !owner.PhysicalClosed() || held.closes.Load() != 1 {
		t.Fatal("original holders not closed exactly once")
	}
}

type publicUnknownShopListener struct {
	closes int
	first  error
}

type publicBlockedShopLease struct{ entered, release, done chan struct{} }

func (l *publicBlockedShopLease) Drain(context.Context) error {
	close(l.entered)
	<-l.release
	close(l.done)
	return nil
}

func TestShopSessionInventoryV4BlockedLeaseRetainsOwnerAfterCancel(t *testing.T) {
	lease := &publicBlockedShopLease{entered: make(chan struct{}), release: make(chan struct{}), done: make(chan struct{})}
	ctx, cancel := context.WithCancel(context.Background())
	result := make(chan error, 1)
	go func() { result <- waitOriginalShopV4LeaseDrain(ctx, lease) }()
	<-lease.entered
	cancel()
	if err := <-result; !errors.Is(err, context.Canceled) {
		t.Fatalf("blocked original ignored cancellation: %v", err)
	}
	select {
	case <-lease.done:
		t.Fatal("blocked original was falsely completed")
	default:
	}
	close(lease.release)
	select {
	case <-lease.done:
	case <-time.After(time.Second):
		t.Fatal("original was lost after cancel")
	}
}

func (l *publicUnknownShopListener) Accept() (net.Conn, error) { return nil, l.first }
func (l *publicUnknownShopListener) Close() error              { l.closes++; return l.first }
func (l *publicUnknownShopListener) Addr() net.Addr {
	return &net.UnixAddr{Name: "PUBLIC", Net: "unix"}
}

func TestShopSessionInventoryV4ServicePreservesUnknownListenerClose(t *testing.T) {
	first := errors.New("PUBLIC listener close unknown")
	listener := &publicUnknownShopListener{first: first}
	authority := &publicInvoiceReadAuthority{}
	service := &OriginalShopInvoiceReadService{listener: listener, authority: authority}
	if err := service.Close(nil); !errors.Is(err, ErrInvalidState) || listener.closes != 0 {
		t.Fatal("nil context touched original listener", err)
	}
	if err := service.Close(context.Background()); !errors.Is(err, first) {
		t.Fatal("missing original listener failure", err)
	}
	if err := service.Close(context.Background()); !errors.Is(err, first) {
		t.Fatal("lost original listener failure", err)
	}
	if listener.closes != 1 || authority.closed.Load() != 0 || service.PhysicalClosed() {
		t.Fatal("unknown original listener was retried or parent released")
	}
}

func TestShopSessionInventoryV4ListenerWaitKeepsOriginalFirstError(t *testing.T) {
	dir, err := os.MkdirTemp("/tmp", "shop-v4-first-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	if err = os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	listener, err := securelink.ListenPrivateWithCloseWitness(filepath.Join(dir, "s"), uint32(os.Geteuid()))
	if err != nil {
		t.Fatal(err)
	}
	first := errors.New("PUBLIC retained Source first cause")
	service := &OriginalShopInvoiceReadService{sessionRequired: true, listener: listener, first: first}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err = service.Close(ctx); !errors.Is(err, first) {
		t.Fatalf("cancel replaced first cause: %v", err)
	}
	closeCtx, finish := context.WithTimeout(context.Background(), 3*time.Second)
	defer finish()
	if err = service.Close(closeCtx); !errors.Is(err, first) || !service.PhysicalClosed() {
		t.Fatalf("drain did not preserve first cause: %v", err)
	}
}

func TestShopSessionInventoryV4RejectsUnqualifiedListenerBeforeLINKRetire(t *testing.T) {
	first := errors.New("PUBLIC first listener close unknown")
	listener := &publicUnknownShopListener{first: first}
	authority := &publicInvoiceReadAuthority{}
	link, err := securelink.NewProductSessionProofV4LocalCallerServer(securelink.LocalCallerServerConfig{
		Service: "shop-v4-public", PeerUID: uint32(os.Geteuid()), PeerPID: os.Getpid(),
		Routes:  []securelink.LocalCallerRoute{{Method: "GET", Path: "/original", Timeout: time.Second}},
		Handler: http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}), RequireOriginalV4ResponseOwner: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	service := &OriginalShopInvoiceReadService{sessionRequired: true, listener: listener, authority: authority, link: link}
	if err := service.Close(context.Background()); !errors.Is(err, securelink.ErrDenied) {
		t.Fatalf("unqualified listener was accepted: %v", err)
	}
	if err := service.Close(context.Background()); !errors.Is(err, securelink.ErrDenied) {
		t.Fatalf("unqualified listener was accepted on recovery: %v", err)
	}
	if listener.closes != 0 || authority.closed.Load() != 0 || service.PhysicalClosed() {
		t.Fatal("unqualified listener was closed or parent released")
	}
	if !errors.Is(link.Join(context.Background()), securelink.ErrDenied) {
		t.Fatal("LINK retired after unknown original listener close")
	}
}

// Controlled ownership mechanics only; this is not an Auth or socket witness.
func TestShopSessionInventoryV4ResponseOwnerRetainsOriginalsUntilDrain(t *testing.T) {
	s, v, ctx, _ := publicShopSessionFixture(t, "buyer")
	session := observeCaptureShopSession(t, s, v, ctx)
	first := errors.New("PUBLIC close pending")
	permission := &publicFinishedShopPermission{first: first}
	held := &originalShopProductReadHold{permission: permission}
	service := &OriginalShopInvoiceReadService{children: map[uint64]originalShopInvoiceReadHold{1: held}}
	req := httptest.NewRequest("GET", "/", nil)
	owner := &shopV4ResponseOwner{service: service, request: req, childID: 1, held: held, session: session, product: "shop.order", order: "PUBLIC-order"}
	if owner.PhysicalClosed() || owner.Drain(context.Background()) == nil {
		t.Fatal("untransferred owner was drained")
	}
	if err := owner.Close(); !errors.Is(err, first) {
		t.Fatalf("first close: %v", err)
	}
	if owner.PhysicalClosed() || session.PhysicalClosed() || len(service.children) != 1 {
		t.Fatal("pending source released its session or child")
	}
	permission.done.Store(true)
	if err := owner.Drain(context.Background()); !errors.Is(err, first) {
		t.Fatalf("lost first error: %v", err)
	}
	if !owner.PhysicalClosed() || !session.PhysicalClosed() || len(service.children) != 0 {
		t.Fatal("original holders did not drain")
	}
	if permission.calls.Load() != 1 {
		t.Fatalf("completed original was closed again: %d", permission.calls.Load())
	}
}

// Exercises the actual LINK Unix connection with controlled Shop holders;
// it does not supply production Auth, a merchant, or a payment.
func TestShopSessionInventoryV4ResponseOwnerRealUnixConnection(t *testing.T) {
	for _, revoked := range []bool{false, true} {
		name := "success"
		if revoked {
			name = "revoked-first-error"
		}
		t.Run(name, func(t *testing.T) { checkShopV4ResponseOwnerRealUnixConnection(t, revoked) })
	}
}

func checkShopV4ResponseOwnerRealUnixConnection(t *testing.T, revoked bool) {
	s, v, ctx, buyer := publicShopSessionFixture(t, "buyer")
	_, merchant := actor(t, 9)
	store, product := setupCatalog(t, s, merchant, 4)
	order, err := s.CreateOrder(buyer, orderInput(store, product, "PUBLIC-v4-unix-order"))
	if err != nil {
		t.Fatal(err)
	}
	session := observeCaptureShopSession(t, s, v, ctx)
	authority := &publicInvoiceReadAuthority{}
	held := &publicInvoiceReadHold{owner: authority}
	service := &OriginalShopInvoiceReadService{sessionRequired: true, authority: authority, children: map[uint64]originalShopInvoiceReadHold{1: held}}
	dir, err := os.MkdirTemp("/tmp", "shop-v4-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	if err = os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	socket := filepath.Join(dir, "s")
	listener, err := securelink.ListenPrivateWithCloseWitness(socket, uint32(os.Geteuid()))
	if err != nil {
		t.Fatal(err)
	}
	ownerCh := make(chan *shopV4ResponseOwner, 1)
	server, err := securelink.NewProductSessionProofV4LocalCallerServer(securelink.LocalCallerServerConfig{
		Service: "shop-v4-public", PeerUID: uint32(os.Geteuid()), PeerPID: os.Getpid(), RequireOriginalV4ResponseOwner: true,
		Routes: []securelink.LocalCallerRoute{{Method: "GET", Path: "/original", Timeout: 3 * time.Second}},
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			caller, e := securelink.LocalCallerFromRequest(r)
			if e != nil {
				t.Error(e)
				return
			}
			owner := &shopV4ResponseOwner{service: service, request: r, childID: 1, held: held, session: session, product: "shop.order", order: order.ID, currentSnapshot: func(context.Context) error { return nil }}
			lease, e := caller.AdoptOriginalV4ResponseOwner(r, owner)
			if e != nil {
				t.Error(e)
				return
			}
			service.stateMu.Lock()
			service.v4Leases = map[*securelink.OriginalV4ResponseLease]struct{}{lease: {}}
			service.stateMu.Unlock()
			if session.PhysicalClosed() || held.closes.Load() != 0 {
				t.Error("owner released before first response")
			}
			ownerCh <- owner
			if revoked {
				if e := s.RevokeOriginalShopSession(ctx); e != nil {
					t.Error(e)
					return
				}
			}
			_, _ = w.Write([]byte("original"))
		}),
	})
	if err != nil {
		t.Fatal(err)
	}
	service.link = server
	service.listener = listener
	done := make(chan error, 1)
	go func() { done <- server.Serve(listener) }()
	peer, err := net.DialTimeout("unix", socket, 3*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer peer.Close()
	_ = peer.SetDeadline(time.Now().Add(5 * time.Second))
	_, err = fmt.Fprintf(peer, "GET /original HTTP/1.1\r\nHost: shop-v4-public\r\n%s: Aa\r\nConnection: close\r\n\r\n", securelink.ProductSessionProofV4Header)
	if err != nil {
		t.Fatal(err)
	}
	response, err := http.ReadResponse(bufio.NewReader(peer), &http.Request{Method: "GET"})
	if err != nil {
		t.Fatal(err)
	}
	body, err := io.ReadAll(response.Body)
	_ = response.Body.Close()
	if err != nil || (!revoked && (response.StatusCode != 200 || string(body) != "original")) || (revoked && response.StatusCode != 403) {
		t.Fatalf("response %d %q: %v", response.StatusCode, body, err)
	}
	owner := <-ownerCh
	deadline := time.Now().Add(3 * time.Second)
	for !owner.PhysicalClosed() && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if !owner.PhysicalClosed() || held.closes.Load() != 1 {
		t.Fatal("same original holders did not close after Unix connection")
	}
	if !revoked {
		cancelled, cancel := context.WithCancel(context.Background())
		cancel()
		if err := service.Close(cancelled); !errors.Is(err, context.Canceled) {
			t.Fatalf("cancelled close: %v", err)
		}
		if service.PhysicalClosed() || authority.closed.Load() != 0 {
			t.Fatal("cancelled close released parent")
		}
	}
	closeCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	closeErr := service.Close(closeCtx)
	if (!revoked && closeErr != nil) || (revoked && closeErr == nil) {
		t.Fatalf("original close error: %v", closeErr)
	}
	if !service.PhysicalClosed() || authority.closed.Load() != 1 {
		t.Fatal("drained LINK did not release original parent")
	}
	select {
	case <-done:
	case <-closeCtx.Done():
		t.Fatal("service did not drain")
	}
}

func TestShopSessionInventoryV4ResponseOwnerFencesExactRequestAndOrder(t *testing.T) {
	s, v, ctx, buyer := publicShopSessionFixture(t, "buyer")
	_, merchant := actor(t, 9)
	store, product := setupCatalog(t, s, merchant, 4)
	order, err := s.CreateOrder(buyer, orderInput(store, product, "PUBLIC-v4-owner-order"))
	if err != nil {
		t.Fatal(err)
	}
	session := observeCaptureShopSession(t, s, v, ctx)
	authority := &publicInvoiceReadAuthority{}
	held := &publicInvoiceReadHold{owner: authority}
	service := &OriginalShopInvoiceReadService{children: map[uint64]originalShopInvoiceReadHold{1: held}}
	req := httptest.NewRequest("GET", "/", nil)
	owner := &shopV4ResponseOwner{service: service, request: req, childID: 1, held: held, session: session, product: "shop.order", order: order.ID, currentSnapshot: func(context.Context) error { return nil }}
	if err := owner.Current(req); err != nil {
		t.Fatalf("original request and order: %v", err)
	}
	owner.currentSnapshot = nil
	if err := owner.Current(req); err == nil {
		t.Fatal("missing original snapshot fence was accepted")
	}
	owner.currentSnapshot = func(context.Context) error { return nil }
	if err := owner.Current(req.Clone(req.Context())); err == nil {
		t.Fatal("different request borrowed the original owner")
	}
	if err := s.RevokeOriginalShopSession(ctx); err != nil {
		t.Fatal(err)
	}
	if err := owner.Current(req); err == nil {
		t.Fatal("revoked original session passed the response fence")
	}
	if err := owner.Close(); err != nil {
		t.Fatal(err)
	}
	if !owner.PhysicalClosed() || held.closes.Load() != 1 {
		t.Fatal("original holders did not close exactly once")
	}
}
