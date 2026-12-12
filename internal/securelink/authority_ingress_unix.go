//go:build linux || darwin

package securelink

import (
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"reflect"
	"strconv"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/securelink/native"
	"golang.org/x/sys/unix"
)

// AuthorityIPCIngress accepts only the exact request privately bound by the
// native TLS HTTP server. It opens one registered Unix connection and transfers
// one control capability for that request. No HTTP/header/JSON constructor can
// manufacture the original TLS connection, Gate or control capability.
type AuthorityIPCIngress struct {
	cfg            AuthorityIPCIngressConfig
	routes         map[string]AuthorityIngressRoute
	mu             sync.Mutex
	retired        bool
	active         map[*authorityIngressRequest]bool
	pairFirst      error
	changed        chan struct{}
	drained        chan struct{}
	drainClosed    bool
	retireDeadline time.Time // one shared refusal-selection deadline
	stopWorkers    int
}

type authorityIngressRequest struct {
	ingress                           *AuthorityIPCIngress
	request                           *http.Request
	originalBody                      io.ReadCloser
	ctx                               context.Context
	cancel                            context.CancelFunc
	tls                               *native.Conn
	route                             AuthorityIngressRoute
	body                              []byte
	contentType                       string
	contentLength                     int64
	active                            atomic.Bool
	mu                                sync.Mutex
	data                              *net.UnixConn
	dataOwner                         *authorityPrivateDialAttempt
	control                           *authorityTransferredControl
	controlPair                       *authorityControlPairOwner
	pairUnknown                       atomic.Bool
	binding                           *serviceChannelBinding
	dispatchInFlight                  int // protected by ingress.mu
	dispatchByKind                    [5]int
	backendPossible, backendConfirmed bool
	dispatchSecondary                 []error
	dispatchSecondaryOverflow         bool
	beforeDispatch                    func(authorityDispatchKind) // per-request tests only; never authority
	afterSCM                          func()                      // per-request tests only; never authority
	retireRefusal                     chan struct{}               // protected by ingress.mu
	refusalSelected, refusalExpired   bool
	retireStopScheduled               bool
	retireStopDone                    chan struct{}
	retireStopErr                     error
	retireStopCompletedAt             time.Time
	retireTLSDone                     chan struct{}
	retireTLSError                    error
	retireTLSCompletedAt              time.Time
	handlerReturned                   bool
}

// A timed-out or uncertain original close continues to hold its request,
// ingress and native connection even if external owners disappear.
var authorityRetireTLSCustody = struct {
	sync.Mutex
	live map[*authorityIngressRequest]struct{}
}{live: make(map[*authorityIngressRequest]struct{})}

type authorityDispatchKind uint8

const (
	authorityDispatchSCM authorityDispatchKind = iota
	authorityDispatchBackend
	authorityDispatchControl
	authorityDispatchDeny
	authorityDispatchResponse
)

func (i *AuthorityIPCIngress) markDispatchUnknownLocked(s *authorityIngressRequest, cause error) {
	s.pairUnknown.Store(true)
	if i.pairFirst == nil {
		i.pairFirst = errors.Join(errAuthorityControlPairUnknown, cause)
		if i.changed != nil {
			close(i.changed)
			i.changed = make(chan struct{})
		}
	} else if cause != nil {
		if len(s.dispatchSecondary) < 64 {
			s.dispatchSecondary = append(s.dispatchSecondary, cause)
		} else {
			s.dispatchSecondaryOverflow = true
		}
	}
}

// Caller holds the exact original Gate lock. This is local state only; no
// external authorization callback or socket I/O runs under either lock.
func (s *authorityIngressRequest) gateCurrentLocked() error {
	b := s.binding
	if b == nil || b.gate == nil || b.conn == nil || s.tls != b.conn || b.id == (native.ConnectionID{}) || b.conn.ID() != b.id {
		return ErrDenied
	}
	g := b.gate
	if _, retired := g.retired[b.id]; retired {
		return ErrRevoked
	}
	record, ok := g.connections[b.id]
	if !ok || record.conn == nil || record.conn.ID() != b.id {
		return ErrDenied
	}
	peer, err := g.authenticateLocked(b.conn.Snapshot(), b.edge, b.method, b.path, time.Now())
	if err != nil {
		return err
	}
	if record.peer != peer {
		return ErrRevoked
	}
	return nil
}

// Caller holds ingress.mu after the original Gate has been checked while its
// lock remains held. The direct state transition is also exercised by tests.
func (s *authorityIngressRequest) beginDispatchLocked(kind authorityDispatchKind) error {
	i := s.ingress
	if int(kind) >= len(s.dispatchByKind) || i.retired || !s.active.Load() || s.ctx.Err() != nil {
		return ErrDenied
	}
	s.dispatchInFlight++
	s.dispatchByKind[kind]++
	if kind == authorityDispatchBackend {
		s.backendPossible = true
	}
	return nil
}

func (s *authorityIngressRequest) finishDispatchLocked(kind authorityDispatchKind, returned bool, cause error) {
	s.dispatchInFlight--
	s.dispatchByKind[kind]--
	if !returned || cause != nil {
		s.ingress.markDispatchUnknownLocked(s, cause)
	}
}

// Gate -> ingress is the sole lock order for selection. The callback executes
// outside both locks; a prior selection is not a retractable receipt.
func (s *authorityIngressRequest) dispatch(kind authorityDispatchKind, fn func() error) (err error) {
	i := s.ingress
	returned, selected := false, false
	defer func() {
		value := recover()
		i.mu.Lock()
		if selected {
			cause := error(nil)
			if original, ok := value.(error); ok {
				cause = original
			} else if value != nil {
				cause = &authorityControlPairPanic{value: value}
			} else if returned {
				cause = err
			}
			s.finishDispatchLocked(kind, returned, cause)
		} else if !returned {
			cause := error(nil)
			if original, ok := value.(error); ok {
				cause = original
			} else if value != nil {
				cause = &authorityControlPairPanic{value: value}
			}
			i.markDispatchUnknownLocked(s, cause)
		}
		i.mu.Unlock()
		if value != nil {
			panic(value)
		}
	}()
	i.mu.Lock()
	hook := s.beforeDispatch
	i.mu.Unlock()
	if hook != nil {
		hook(kind)
	}
	if s.binding == nil || s.binding.gate == nil {
		returned = true
		return ErrDenied
	}
	g := s.binding.gate
	g.mu.Lock()
	if err = s.gateCurrentLocked(); err != nil {
		g.mu.Unlock()
		returned = true
		return err
	}
	i.mu.Lock()
	err = s.beginDispatchLocked(kind)
	if err == nil {
		selected = true
	}
	i.mu.Unlock()
	g.mu.Unlock()
	if err != nil {
		returned = true
		return err
	}
	err = fn()
	returned = true
	return err
}

func (s *authorityIngressRequest) confirmBackend() error {
	if s.binding == nil || s.binding.gate == nil {
		return ErrDenied
	}
	g := s.binding.gate
	g.mu.Lock()
	defer g.mu.Unlock()
	if err := s.gateCurrentLocked(); err != nil {
		return err
	}
	i := s.ingress
	i.mu.Lock()
	defer i.mu.Unlock()
	if i.retired || !s.active.Load() || s.ctx.Err() != nil || !s.backendPossible {
		return ErrDenied
	}
	s.backendConfirmed = true
	return nil
}

// This private, normally nil seam pauses only the original test request. It
// supplies no identity or authorization decision.
func (s *authorityIngressRequest) callAfterSCM() {
	i := s.ingress
	i.mu.Lock()
	hook := s.afterSCM
	i.mu.Unlock()
	if hook == nil {
		return
	}
	returned := false
	defer func() {
		value := recover()
		if !returned {
			var cause error
			if original, ok := value.(error); ok {
				cause = original
			} else if value != nil {
				cause = &authorityControlPairPanic{value: value}
			}
			i.mu.Lock()
			i.markDispatchUnknownLocked(s, cause)
			i.mu.Unlock()
		}
		if value != nil {
			panic(value)
		}
	}()
	hook()
	returned = true
}

func NewAuthorityIPCIngress(cfg AuthorityIPCIngressConfig) (*AuthorityIPCIngress, error) {
	return newAuthorityIPCIngress(cfg, 2)
}

// The constructor's finite route cardinality is selected by its original
// purpose-specific caller, never by request DATA or an exported generic flag.
func newAuthorityIPCIngress(cfg AuthorityIPCIngressConfig, maxRoutes int) (*AuthorityIPCIngress, error) {
	if !localService(cfg.Service) || cfg.PeerUID == 0 || cfg.PeerPID <= 0 || len(cfg.Routes) == 0 || len(cfg.Routes) > maxRoutes {
		return nil, ErrDenied
	}
	if err := privateParent(cfg.SocketPath, cfg.PeerUID); err != nil {
		return nil, err
	}
	if cfg.MaxHeaderBytes == 0 {
		cfg.MaxHeaderBytes = 16 << 10
	}
	if cfg.MaxConcurrentRequests == 0 {
		cfg.MaxConcurrentRequests = 16
	}
	if cfg.MaxHeaderBytes < 1 || cfg.MaxHeaderBytes > 64<<10 || cfg.MaxConcurrentRequests < 1 || cfg.MaxConcurrentRequests > 64 {
		return nil, ErrBounds
	}
	routes := make(map[string]AuthorityIngressRoute, len(cfg.Routes))
	for _, r := range cfg.Routes {
		if r.Method != http.MethodPost || r.MaxResponseBytes < 1 || r.MaxResponseBytes > 16<<20 {
			return nil, ErrDenied
		}
		if _, err := localRoutes([]LocalCallerRoute{{Method: r.Method, Path: r.Path, MaxBodyBytes: r.MaxRequestBytes, Timeout: r.Timeout}}); err != nil {
			return nil, err
		}
		key := r.Method + " " + r.Path
		if _, exists := routes[key]; exists {
			return nil, ErrDenied
		}
		routes[key] = r
	}
	cfg.Routes = nil
	return &AuthorityIPCIngress{cfg: cfg, routes: routes, active: make(map[*authorityIngressRequest]bool), drained: make(chan struct{}), changed: make(chan struct{})}, nil
}

func (i *AuthorityIPCIngress) finishDrainLocked() {
	if i.retired && len(i.active) == 0 && i.stopWorkers == 0 && !i.drainClosed {
		i.drainClosed = true
		close(i.drained)
	}
}

// Keep the original request in the ingress ledger while either selected
// retirement worker or its own handler remains active or uncertain.
func (i *AuthorityIPCIngress) finishRequestLocked(s *authorityIngressRequest) {
	if !s.handlerReturned || s.pairUnknown.Load() {
		return
	}
	for _, done := range []<-chan struct{}{s.retireStopDone, s.retireTLSDone} {
		if done != nil {
			select {
			case <-done:
			default:
				return
			}
		}
	}
	delete(i.active, s)
}

func (i *AuthorityIPCIngress) settleControlPair(s *authorityIngressRequest, pair *authorityControlPairOwner) {
	state := pair.status()
	if state.Started && !state.Returned {
		first := state.FirstError
		if first == nil {
			first = errAuthorityControlPairUnknown
		}
		s.pairUnknown.Store(true)
		i.mu.Lock()
		if i.pairFirst == nil {
			i.pairFirst = first
			if i.changed != nil {
				close(i.changed)
				i.changed = make(chan struct{})
			}
		}
		i.mu.Unlock()
	}
	if state.Transferred {
		if err := pair.retireAndJoinTransferred(); err != nil {
			s.pairUnknown.Store(true)
			i.mu.Lock()
			if i.pairFirst == nil {
				i.pairFirst = err
				if i.changed != nil {
					close(i.changed)
					i.changed = make(chan struct{})
				}
			}
			i.mu.Unlock()
		}
	}
	if done, first := releaseAuthorityControlPairCallerIfDone(s, pair); !done {
		s.pairUnknown.Store(true)
		i.mu.Lock()
		if i.pairFirst == nil {
			i.pairFirst = first
			if i.changed != nil {
				close(i.changed)
				i.changed = make(chan struct{})
			}
		}
		i.mu.Unlock()
	}
}

func (i *AuthorityIPCIngress) settlePrivateDial(s *authorityIngressRequest, dial *authorityPrivateDialAttempt) {
	dial.requestClose()
	if err := dial.joinClose(); err != nil {
		s.pairUnknown.Store(true)
		i.mu.Lock()
		if i.pairFirst == nil {
			i.pairFirst = err
			if i.changed != nil {
				close(i.changed)
				i.changed = make(chan struct{})
			}
		}
		i.mu.Unlock()
	}
}

func (i *AuthorityIPCIngress) Retire() error {
	if i == nil {
		return nil
	}
	i.mu.Lock()
	if !i.retired {
		i.retireDeadline = time.Now().Add(500 * time.Millisecond)
	}
	i.retired = true
	requests := make([]*authorityIngressRequest, 0, len(i.active))
	var stops []*authorityIngressRequest
	var tlsWorkers []*authorityIngressRequest
	for s := range i.active {
		s.active.Store(false)
		if !s.retireStopScheduled {
			s.retireStopScheduled = true
			s.retireStopDone = make(chan struct{})
			i.stopWorkers++
			stops = append(stops, s)
		}
		if s.backendPossible && !s.backendConfirmed && s.dispatchByKind[authorityDispatchResponse] == 0 && s.retireRefusal == nil {
			s.retireRefusal = make(chan struct{})
		}
		if s.tls != nil && s.retireTLSDone == nil {
			s.retireTLSDone = make(chan struct{})
			i.stopWorkers++
			authorityRetireTLSCustody.Lock()
			authorityRetireTLSCustody.live[s] = struct{}{}
			authorityRetireTLSCustody.Unlock()
			tlsWorkers = append(tlsWorkers, s)
		}
		if s.dispatchInFlight != 0 || (s.backendPossible && !s.backendConfirmed) {
			i.markDispatchUnknownLocked(s, nil)
		}
		requests = append(requests, s)
	}
	i.finishDrainLocked()
	i.mu.Unlock()
	for _, s := range requests {
		s.cancel()
	}
	for _, s := range stops {
		go s.retireStop()
	}
	for _, s := range tlsWorkers {
		go s.retireTLS()
	}
	var result error
	observe := func(s *authorityIngressRequest, done <-chan struct{}, deadline time.Time, stop bool) {
		if done != nil {
			if remaining := time.Until(deadline); remaining > 0 {
				timer := time.NewTimer(remaining)
				select {
				case <-done:
				case <-timer.C:
				}
				if !timer.Stop() {
					select {
					case <-timer.C:
					default:
					}
				}
			}
			i.mu.Lock()
			select {
			case <-done:
				at, first := s.retireTLSCompletedAt, s.retireTLSError
				if stop {
					at, first = s.retireStopCompletedAt, s.retireStopErr
				}
				if at.IsZero() || at.After(deadline) {
					i.markDispatchUnknownLocked(s, nil)
					result = errors.Join(result, errAuthorityControlPairUnknown)
				}
				result = errors.Join(result, first)
			default:
				i.markDispatchUnknownLocked(s, nil)
				result = errors.Join(result, errAuthorityControlPairUnknown)
			}
			i.mu.Unlock()
		}
	}
	for _, s := range requests {
		i.mu.Lock()
		stopDone, tlsDone, deadline := s.retireStopDone, s.retireTLSDone, i.retireDeadline
		i.mu.Unlock()
		observe(s, stopDone, deadline, true)
		observe(s, tlsDone, deadline, false)
	}
	i.mu.Lock()
	first := i.pairFirst
	i.mu.Unlock()
	return errors.Join(first, result)
}

// The original action and all of its defers must return before its observer
// publishes retirement completion. Goexit/panic remains UNKNOWN.
func observeAuthorityRetireAction(action func() error) error {
	result := make(chan error, 1)
	go func() {
		returned := false
		defer func() {
			value := recover()
			if !returned {
				first := error(errAuthorityControlPairUnknown)
				if cause, ok := value.(error); ok {
					first = errors.Join(first, cause)
				} else if value != nil {
					first = errors.Join(first, &authorityControlPairPanic{value: value})
				}
				result <- first
			}
			close(result)
		}()
		first := action()
		returned = true
		result <- first
	}()
	first, ok := <-result
	if !ok {
		return errAuthorityControlPairUnknown
	}
	<-result // wait for the action wrapper's final defer, not just its value
	return first
}

func (s *authorityIngressRequest) retireTLS() {
	i := s.ingress
	first := observeAuthorityRetireAction(func() error { return s.retireTLSAction() })
	completedAt := time.Now()
	i.mu.Lock()
	s.retireTLSError, s.retireTLSCompletedAt = first, completedAt
	if first != nil || completedAt.After(i.retireDeadline) {
		i.markDispatchUnknownLocked(s, first)
	}
	i.stopWorkers--
	close(s.retireTLSDone)
	i.finishRequestLocked(s)
	i.finishDrainLocked()
	i.mu.Unlock()
}

func (s *authorityIngressRequest) retireTLSAction() error {
	i := s.ingress
	i.mu.Lock()
	refusal, deadline := s.retireRefusal, i.retireDeadline
	i.mu.Unlock()
	if refusal != nil {
		if remaining := time.Until(deadline); remaining > 0 {
			timer := time.NewTimer(remaining)
			select {
			case <-refusal:
			case <-timer.C:
			}
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
		}
		i.mu.Lock()
		s.refusalExpired = true
		i.mu.Unlock()
	}
	first := s.tls.Close()
	if errors.Is(first, native.ErrTransportClosePending) {
		done := s.tls.OriginalTransportCloseDone()
		if done == nil {
			first = native.ErrTransportCloseUnknown
		} else {
			<-done
			first = s.tls.Close()
		}
	}
	if first == nil {
		status := s.tls.CloseStatus()
		if !status.Transport.Confirmed || !status.NativeReleased {
			first = native.ErrTransportCloseUnknown
		}
	}
	if first == nil {
		func() {
			authorityRetireTLSCustody.Lock()
			defer authorityRetireTLSCustody.Unlock()
			delete(authorityRetireTLSCustody.live, s)
		}()
	}
	return first
}

// The request and its original owners remain held by this worker and the
// normal caller custody until stop returns. An interruption cannot become a
// successful drain merely because the goroutine exited.
func (s *authorityIngressRequest) retireStop() {
	i := s.ingress
	first := observeAuthorityRetireAction(func() error { return s.retireStopAction() })
	completedAt := time.Now()
	i.mu.Lock()
	s.retireStopErr, s.retireStopCompletedAt = first, completedAt
	if first != nil || completedAt.After(i.retireDeadline) {
		i.markDispatchUnknownLocked(s, first)
	}
	i.stopWorkers--
	close(s.retireStopDone)
	i.finishRequestLocked(s)
	i.finishDrainLocked()
	i.mu.Unlock()
}

func (s *authorityIngressRequest) retireStopAction() error {
	var first error
	s.stop()
	s.mu.Lock()
	control, dial := s.control, s.dataOwner
	s.mu.Unlock()
	if control != nil {
		status := control.owner.status()
		if status.Started && !status.Returned {
			done := control.owner.closeDone()
			if done != nil {
				<-done
			}
			status = control.owner.status()
		}
		if !status.Confirmed {
			cause := status.FirstError
			if cause == nil {
				cause = errAuthorityControlPairUnknown
			}
			first = errors.Join(first, cause)
		}
	}
	if dial != nil {
		first = errors.Join(first, dial.joinClose())
	}
	return first
}

func (i *AuthorityIPCIngress) Join(ctx context.Context) error {
	if i == nil || ctx == nil {
		return ErrDenied
	}
	for {
		i.mu.Lock()
		retired, first, changed := i.retired, i.pairFirst, i.changed
		i.mu.Unlock()
		if !retired {
			return ErrDenied
		}
		if first != nil {
			return first
		}
		select {
		case <-i.drained:
			return nil
		case <-changed:
			continue
		case <-ctx.Done():
			i.mu.Lock()
			first = i.pairFirst
			i.mu.Unlock()
			if first != nil {
				return first
			}
			return ctx.Err()
		}
	}
}

func (i *AuthorityIPCIngress) Close() error {
	if i == nil {
		return nil
	}
	_ = i.Retire()
	i.mu.Lock()
	first := i.pairFirst
	i.mu.Unlock()
	if first != nil {
		return first
	}
	select {
	case <-i.drained:
		return nil
	default:
		return ErrLocalCallerDraining
	}
}

func (s *authorityIngressRequest) stop() {
	s.ingress.mu.Lock()
	s.active.Store(false)
	if s.dispatchInFlight != 0 || (s.backendPossible && !s.backendConfirmed) {
		s.ingress.markDispatchUnknownLocked(s, nil)
	}
	s.ingress.mu.Unlock()
	s.mu.Lock()
	dial, control := s.dataOwner, s.control
	s.mu.Unlock()
	if control != nil {
		if err := control.Close(); err != nil && !errors.Is(err, errAuthorityTransferredClosePending) {
			s.ingress.mu.Lock()
			s.ingress.markDispatchUnknownLocked(s, err)
			s.ingress.mu.Unlock()
		}
	}
	if dial != nil {
		dial.requestClose()
	}
}

func (s *authorityIngressRequest) abort() {
	s.stop()
	s.ingress.mu.Lock()
	grace := s.retireRefusal != nil
	s.ingress.mu.Unlock()
	if grace {
		return
	}
	// Unblocks a partial original request body on deadline/disconnect/retire.
	// Ordinary successful completion closes only its local control/data fds.
	if s.tls != nil {
		_ = s.tls.Close()
	}
}

// Only the original handler can emit this fixed refusal. A successful flush
// is a local write observation, not a remote or business receipt.
func (s *authorityIngressRequest) backendFailure(w http.ResponseWriter, message string, cause error) {
	i := s.ingress
	i.mu.Lock()
	if cause != nil && s.backendPossible && !s.backendConfirmed {
		i.markDispatchUnknownLocked(s, cause)
	}
	done, retired := s.retireRefusal, i.retired
	selected := done != nil && !s.refusalExpired && !s.refusalSelected && time.Now().Before(i.retireDeadline)
	if selected {
		s.refusalSelected = true
	}
	i.mu.Unlock()
	if !selected {
		if retired {
			panic(http.ErrAbortHandler)
		}
		http.Error(w, message, http.StatusBadGateway)
		return
	}
	returned := false
	var writeErr error
	defer func() {
		value := recover()
		if original, ok := value.(error); ok {
			writeErr = original
		} else if value != nil {
			writeErr = &authorityControlPairPanic{value: value}
		}
		i.mu.Lock()
		if !returned || writeErr != nil {
			i.markDispatchUnknownLocked(s, writeErr)
		}
		close(done)
		i.mu.Unlock()
		if value != nil {
			panic(value)
		}
	}()
	const body = "invalid authority response\n"
	h := w.Header()
	h.Set("Content-Type", "text/plain; charset=utf-8")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(http.StatusBadGateway)
	n, err := io.WriteString(w, body)
	if err == nil && n != len(body) {
		err = io.ErrShortWrite
	}
	if err == nil {
		err = http.NewResponseController(w).Flush()
	}
	writeErr = err
	returned = true
}

func (s *authorityIngressRequest) attach(data *net.UnixConn, control *authorityTransferredControl) error {
	s.mu.Lock()
	if !s.active.Load() || s.ctx.Err() != nil {
		dial := s.dataOwner
		s.mu.Unlock()
		if dial != nil {
			dial.requestClose()
		}
		if err := control.Close(); err != nil && !errors.Is(err, errAuthorityTransferredClosePending) {
			s.ingress.mu.Lock()
			s.ingress.markDispatchUnknownLocked(s, err)
			s.ingress.mu.Unlock()
		}
		return ErrDenied
	}
	s.data, s.control = data, control
	s.mu.Unlock()
	return nil
}

func sameIngressBody(a, b io.ReadCloser) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	// The real net/http body is comparable; a forged/custom uncomparable body
	// cannot turn a diagnostic request into authority or crash this comparison.
	v := reflect.ValueOf(a)
	return v.Type().Comparable() && reflect.TypeOf(b) == v.Type() && a == b
}

// Unlike the public diagnostic channel getter, this fixed ingress requires the
// complete original body at the private TLS mint point. It cannot qualify a
// replacement reader, forged Content-Length/MIME, or an already consumed prefix.
// Known length is part of this finite profile; chunked input is unavailable.
func sealedAuthorityIngressBinding(r *http.Request) (*serviceChannelBinding, error) {
	if r == nil {
		return nil, ErrDenied
	}
	binding, ok := r.Context().Value(serviceChannelKey{}).(*serviceChannelBinding)
	if !ok || binding == nil || binding.request != r || binding.conn == nil || !sameIngressBody(binding.body, r.Body) || binding.contentLength < 0 || binding.contentLength != r.ContentLength || len(binding.contentTypes) != 1 || binding.contentTypes[0] != "application/json" || len(r.Header.Values("Content-Type")) != 1 || r.Header.Get("Content-Type") != binding.contentTypes[0] {
		return nil, ErrDenied
	}
	if err := authorityIngressFrontendLive(r, binding); err != nil {
		return nil, err
	}
	return binding, nil
}

// A native snapshot cannot observe a TCP FIN that net/http has not processed
// yet. Inspect only closure on the original fd (without consuming TLS bytes),
// and require the same actual native endpoint as the private server binding.
func authorityIngressFrontendLive(r *http.Request, binding *serviceChannelBinding) error {
	p, ok := r.Context().Value(connKey{}).(*pendingConn)
	if !ok || p == nil {
		return ErrDenied
	}
	p.mu.Lock()
	rawConn, tlsConn, closed, handshakeErr := p.raw, p.tls, p.closed, p.err
	p.mu.Unlock()
	if closed || handshakeErr != nil || tlsConn != binding.conn {
		return ErrDenied
	}
	sc, ok := rawConn.(syscall.Conn)
	if !ok {
		return ErrDenied
	}
	raw, err := sc.SyscallConn()
	if err != nil {
		return err
	}
	var check error
	err = raw.Control(func(fd uintptr) {
		fds := []unix.PollFd{{Fd: int32(fd), Events: unix.POLLIN}}
		if _, e := unix.Poll(fds, 0); e != nil {
			check = e
			return
		}
		if fds[0].Revents&(unix.POLLHUP|unix.POLLERR|unix.POLLNVAL) != 0 {
			check = ErrDenied
			return
		}
		var b [1]byte
		n, _, e := unix.Recvfrom(int(fd), b[:], unix.MSG_PEEK|unix.MSG_DONTWAIT)
		if e == nil && n == 0 {
			check = ErrDenied
		} else if e != nil && !errors.Is(e, syscall.EAGAIN) && !errors.Is(e, syscall.EWOULDBLOCK) {
			check = e
		}
	})
	if err != nil {
		return err
	}
	return check
}

func (s *authorityIngressRequest) current() (AuthorityIngressMetadata, error) {
	var out AuthorityIngressMetadata
	if !s.active.Load() || s.ctx.Err() != nil || s.request == nil || !sameIngressBody(s.request.Body, s.originalBody) || s.request.ContentLength != s.contentLength || s.request.Header.Get("Content-Type") != s.contentType || len(s.request.Header.Values("Content-Type")) != 1 || localIdentityHeader(s.request.Header) {
		return out, ErrDenied
	}
	if _, err := sealedAuthorityIngressBinding(s.request); err != nil {
		return out, err
	}
	s.ingress.mu.Lock()
	retired := s.ingress.retired
	s.ingress.mu.Unlock()
	if retired {
		return out, ErrDenied
	}
	channel, err := ServiceChannelFromRequest(s.request)
	if err != nil {
		return out, err
	}
	s.mu.Lock()
	data := s.data
	s.mu.Unlock()
	if err = localPeer(data, s.ingress.cfg.PeerUID, s.ingress.cfg.PeerPID); err != nil {
		return out, err
	}
	if !s.active.Load() || s.ctx.Err() != nil {
		return out, ErrDenied
	}
	return AuthorityIngressMetadata{Service: s.ingress.cfg.Service, Method: s.route.Method, Path: s.route.Path, Host: s.request.Host, ContentType: s.contentType, ContentLength: s.contentLength, Channel: AuthorityIngressChannel{Peer: channel.Peer, Exporter: bytes.Clone(channel.Exporter), LocalSAN: channel.LocalSAN}}, nil
}

// The private control protocol is a transport capability, not an Auth message:
// SCM marker 'L'; query 'C'; response BE32(payloadLen), BE32(metaLen), metadata
// JSON, then exact opaque original body. A zero length rejects and closes. No
// more than 64 queries, no concurrent responses, and no post-request replay.
func (s *authorityIngressRequest) serveControl(control *authorityTransferredControl) {
	defer control.Close()
	deny := func() {
		_ = s.dispatch(authorityDispatchDeny, func() error { _, err := control.Write([]byte{0, 0, 0, 0}); return err })
		s.abort()
	}
	for n := 0; ; n++ {
		var query [1]byte
		if _, err := io.ReadFull(control, query[:]); err != nil {
			return
		}
		if query[0] != 'C' || n >= 64 {
			deny()
			return
		}
		metadata, err := s.current()
		if err != nil {
			deny()
			return
		}
		meta, err := json.Marshal(metadata)
		if err != nil || len(meta)+8 > 64<<10 {
			deny()
			return
		}
		payloadLen := 4 + len(meta) + len(s.body)
		if int64(payloadLen+4) > s.route.MaxRequestBytes+64<<10 {
			deny()
			return
		}
		frame := make([]byte, 8, payloadLen+4)
		binary.BigEndian.PutUint32(frame[:4], uint32(payloadLen))
		binary.BigEndian.PutUint32(frame[4:8], uint32(len(meta)))
		frame = append(frame, meta...)
		frame = append(frame, s.body...)
		if err = s.dispatch(authorityDispatchControl, func() error { _, e := io.Copy(control, bytes.NewReader(frame)); return e }); err != nil {
			return
		}
	}
}

func (i *AuthorityIPCIngress) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if i == nil || r == nil || r.URL == nil || r.Method != http.MethodPost || r.URL.String() != r.RequestURI || r.URL.EscapedPath() != r.RequestURI || r.Header.Get("Content-Type") != "application/json" || len(r.Header.Values("Content-Type")) != 1 || localIdentityHeader(r.Header) {
		http.Error(w, "authority transport denied", http.StatusForbidden)
		return
	}
	if _, err := ServiceChannelFromRequest(r); err != nil {
		http.Error(w, "authority transport denied", http.StatusForbidden)
		return
	}
	route, ok := i.routes[r.Method+" "+r.RequestURI]
	if !ok {
		http.Error(w, "authority transport denied", http.StatusForbidden)
		return
	}
	if r.ContentLength > route.MaxRequestBytes {
		http.Error(w, "request too large", http.StatusRequestEntityTooLarge)
		return
	}
	binding, err := sealedAuthorityIngressBinding(r)
	if err != nil {
		http.Error(w, "authority transport denied", http.StatusForbidden)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), route.Timeout)
	s := &authorityIngressRequest{ingress: i, request: r, originalBody: binding.body, ctx: ctx, cancel: cancel, tls: binding.conn, binding: binding, route: route, contentType: binding.contentTypes[0], contentLength: binding.contentLength}
	s.active.Store(true)
	i.mu.Lock()
	if i.retired || len(i.active) >= i.cfg.MaxConcurrentRequests {
		i.mu.Unlock()
		cancel()
		http.Error(w, "authority transport unavailable", http.StatusServiceUnavailable)
		return
	}
	i.active[s] = true
	i.mu.Unlock()
	var controlDone chan struct{}
	stopCancel := context.AfterFunc(ctx, s.abort)
	defer func() {
		i.mu.Lock()
		if s.backendPossible && !s.backendConfirmed {
			i.markDispatchUnknownLocked(s, nil)
		}
		i.mu.Unlock()
		stopCancel()
		s.stop()
		cancel()
		if controlDone != nil {
			<-controlDone
		}
		i.mu.Lock()
		s.handlerReturned = true
		i.finishRequestLocked(s)
		i.finishDrainLocked()
		i.mu.Unlock()
	}()
	deadline, _ := ctx.Deadline()
	if err := binding.conn.SetReadDeadline(deadline); err != nil {
		panic(http.ErrAbortHandler)
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, route.MaxRequestBytes))
	if err != nil || int64(len(body)) != binding.contentLength || ctx.Err() != nil {
		http.Error(w, "invalid authority body", http.StatusBadRequest)
		return
	}
	s.body = bytes.Clone(body)
	dial := newAuthorityPrivateDialAttempt()
	s.mu.Lock()
	s.dataOwner = dial
	stopped := !s.active.Load()
	s.mu.Unlock()
	defer i.settlePrivateDial(s, dial)
	if stopped {
		dial.requestClose()
	}
	data, err := dial.open(ctx, i.cfg.SocketPath, i.cfg.PeerUID)
	if err != nil {
		http.Error(w, "authority backend unavailable", http.StatusBadGateway)
		return
	}
	if err = localPeer(data, i.cfg.PeerUID, i.cfg.PeerPID); err != nil {
		http.Error(w, "authority backend denied", http.StatusBadGateway)
		return
	}
	pair := newAuthorityControlPairOwner()
	s.mu.Lock()
	s.controlPair = pair
	s.mu.Unlock()
	retainAuthorityControlPairCaller(s)
	defer i.settleControlPair(s, pair)
	control, nodeFD, err := pair.open()
	if err != nil {
		http.Error(w, "authority control unavailable", http.StatusBadGateway)
		return
	}
	defer nodeFD.Close()
	if err = s.attach(data, control); err != nil {
		panic(http.ErrAbortHandler)
	}
	_ = data.SetDeadline(deadline)
	_ = control.SetDeadline(deadline)
	if _, err = s.current(); err != nil {
		http.Error(w, "authority transport denied", http.StatusForbidden)
		return
	}
	rights := unix.UnixRights(int(nodeFD.Fd()))
	err = s.dispatch(authorityDispatchSCM, func() error {
		n, oobn, e := data.WriteMsgUnix([]byte{'L'}, rights, nil)
		if e != nil {
			return e
		}
		if n != 1 || oobn != len(rights) {
			return ErrDenied
		}
		return nil
	})
	if err != nil {
		http.Error(w, "authority control transfer failed", http.StatusBadGateway)
		return
	}
	if err = nodeFD.Close(); err != nil {
		http.Error(w, "authority control transfer failed", http.StatusBadGateway)
		return
	}
	s.callAfterSCM()
	controlDone = make(chan struct{})
	go func() { defer close(controlDone); s.serveControl(control) }()
	req, err := http.NewRequestWithContext(ctx, r.Method, "http://"+i.cfg.Service+route.Path, bytes.NewReader(s.body))
	if err != nil {
		panic(http.ErrAbortHandler)
	}
	req.Header.Set("Content-Type", s.contentType)
	req.ContentLength = r.ContentLength
	req.Close = true
	if _, err = s.current(); err != nil {
		panic(http.ErrAbortHandler)
	}
	// This is the one dispatch attempt. A partial write/read is never retried
	// and never replaced by an authorization receipt or a new operation.
	if err = s.dispatch(authorityDispatchBackend, func() error { return req.Write(data) }); err != nil {
		s.backendFailure(w, "authority backend exchange failed", err)
		return
	}
	budget := &wireBudget{reader: data, remaining: int64(i.cfg.MaxHeaderBytes)}
	reader := bufio.NewReader(budget)
	resp, err := http.ReadResponse(reader, req)
	if err != nil {
		s.backendFailure(w, "invalid authority response", err)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode > 599 || resp.Header.Get("Content-Type") != "application/json" || len(resp.Header.Values("Content-Type")) != 1 || resp.ContentLength > route.MaxResponseBytes || resp.Header.Get("Content-Encoding") != "" || resp.Header.Get("Upgrade") != "" {
		s.backendFailure(w, "invalid authority response", ErrDenied)
		return
	}
	budget.remaining = route.MaxResponseBytes + int64(i.cfg.MaxHeaderBytes) - int64(reader.Buffered())
	responseBody, err := io.ReadAll(io.LimitReader(resp.Body, route.MaxResponseBytes+1))
	if err != nil || int64(len(responseBody)) > route.MaxResponseBytes || ctx.Err() != nil {
		cause := err
		if cause == nil {
			if ctx.Err() != nil {
				cause = ctx.Err()
			} else {
				cause = ErrBounds
			}
		}
		s.backendFailure(w, "invalid authority response", cause)
		return
	}
	if _, err = ServiceChannelFromRequest(r); err != nil {
		http.Error(w, "authority transport denied", http.StatusForbidden)
		return
	}
	if _, err = sealedAuthorityIngressBinding(r); err != nil {
		http.Error(w, "authority transport denied", http.StatusForbidden)
		return
	}
	if err = s.confirmBackend(); err != nil {
		panic(http.ErrAbortHandler)
	}
	if err = s.dispatch(authorityDispatchResponse, func() error {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(resp.StatusCode)
		_, err := w.Write(responseBody)
		return err
	}); err != nil {
		panic(http.ErrAbortHandler)
	}
}
