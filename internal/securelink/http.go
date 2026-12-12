package securelink

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/securelink/native"
)

type HTTPClientConfig struct {
	TLS                     native.Config
	Gate                    *Gate
	EdgeID, Address, Origin string
	Timeout, IdleTTL        time.Duration
	MaxConnections          int
	MaxResponseBytes        int64
}
type pooledConn struct {
	conn   *native.Conn
	reader *bufio.Reader
	until  time.Time
	budget *wireBudget
}

// A per-response wire budget bounds status/header parsing before ReadResponse
// allocates its map, and bounds chunk metadata/trailers as well as body bytes.
type wireBudget struct {
	reader    io.Reader
	remaining int64
}

func (b *wireBudget) Read(p []byte) (int, error) {
	if b.remaining <= 0 {
		return 0, ErrBounds
	}
	if int64(len(p)) > b.remaining {
		p = p[:b.remaining]
	}
	n, err := b.reader.Read(p)
	b.remaining -= int64(n)
	return n, err
}

// Transport is an identity-isolated, bounded HTTP/1.1 pool over the native TLS
// endpoint. It never uses environment proxies, follows redirects, retries a
// request, resumes TLS, or falls back to plaintext/ordinary TLS.
type Transport struct {
	tls                   *native.Context
	gate                  *Gate
	edge, address, origin string
	idleTTL               time.Duration
	maxResponse           int64
	slots                 chan struct{}
	mu                    sync.Mutex
	idle                  []*pooledConn
	all                   map[*native.Conn]bool
	retiring              map[native.ConnectionID]*native.Conn
	closed                bool
	acquiring             int
	dialReservations      int
	closeWorkers          int
	closeErr              error
	closeNotify           chan struct{}
}

// reserveDialLocked accounts only new sockets. Existing connections and
// post-handshake operations are already accounted for by all.
func (t *Transport) reserveDialLocked() bool {
	if limit := cap(t.slots); limit > 0 && len(t.all)+t.dialReservations >= limit {
		return false
	}
	t.dialReservations++
	return true
}

// A failed or non-returning dial path fences later dials before the old
// reservation becomes available. This executes for panic and Goexit as well.
func (t *Transport) finishDialReservation(reserved, returned bool, value any) {
	t.mu.Lock()
	if !returned {
		t.closeErr = errors.Join(t.closeErr, native.ErrTransportCloseUnknown)
		if cause, ok := value.(error); ok {
			t.closeErr = errors.Join(t.closeErr, cause)
		}
		closingTransportCustody.Lock()
		closingTransportCustody.live[t] = struct{}{}
		closingTransportCustody.Unlock()
		t.signalCloseLocked()
	}
	if reserved {
		t.dialReservations--
	}
	t.mu.Unlock()
}

// A closing transport remains owned while an acquisition or original close is
// in flight, and permanently if any first close is uncertain.
var closingTransportCustody = struct {
	sync.Mutex
	live map[*Transport]struct{}
}{live: make(map[*Transport]struct{})}

func (t *Transport) closeStatusLocked() error {
	if t.acquiring != 0 || t.closeWorkers != 0 {
		return errors.Join(t.closeErr, native.ErrTransportClosePending)
	}
	return t.closeErr
}

func (t *Transport) signalCloseLocked() {
	if t.closeNotify != nil {
		close(t.closeNotify)
	}
	t.closeNotify = make(chan struct{})
}

func (t *Transport) releaseCloseCustodyLocked() {
	if t.acquiring == 0 && t.closeWorkers == 0 && t.closeErr == nil {
		closingTransportCustody.Lock()
		delete(closingTransportCustody.live, t)
		closingTransportCustody.Unlock()
	}
}

// reserveRetirementLocked selects one logical retirement per native
// connection, before any physical close. The worker owns it until completion.
func (t *Transport) reserveRetirementLocked(conn *native.Conn) bool {
	if t.retiring == nil {
		t.retiring = make(map[native.ConnectionID]*native.Conn)
	}
	id := conn.ID()
	if _, ok := t.retiring[id]; ok {
		return false
	}
	t.retiring[id] = conn
	t.closeWorkers++
	closingTransportCustody.Lock()
	closingTransportCustody.live[t] = struct{}{}
	closingTransportCustody.Unlock()
	return true
}

func finishOriginalConnClose(conn *native.Conn) error {
	err := conn.Close()
	if errors.Is(err, native.ErrTransportClosePending) {
		done := conn.OriginalTransportCloseDone()
		if done == nil {
			err = native.ErrTransportCloseUnknown
		} else {
			<-done
			// The original physical close was already selected. This call only
			// observes that result and completes native SSL release if possible.
			err = conn.Close()
		}
	}
	return err
}

func finishOriginalOwnerClose(owner *native.OwnedTransport) error {
	err := owner.Close()
	if errors.Is(err, native.ErrTransportClosePending) {
		done := owner.CloseDone()
		if done == nil {
			return native.ErrTransportCloseUnknown
		}
		<-done
		err = owner.Close()
	}
	return err
}

func (t *Transport) retireConnection(conn *native.Conn) error {
	err := finishOriginalConnClose(conn)
	t.noteCloseError(err)
	t.gate.ForgetConnection(conn)
	if err == nil {
		t.mu.Lock()
		delete(t.all, conn)
		delete(t.retiring, conn.ID())
		t.mu.Unlock()
	}
	return nil
}

func (t *Transport) noteCloseError(err error) {
	if err == nil {
		return
	}
	t.mu.Lock()
	t.closeErr = errors.Join(t.closeErr, err)
	t.signalCloseLocked()
	closingTransportCustody.Lock()
	closingTransportCustody.live[t] = struct{}{}
	closingTransportCustody.Unlock()
	t.mu.Unlock()
}

func (t *Transport) closeWorker(fn func() error) {
	returned := false
	defer func() {
		var err error
		if !returned {
			value := recover()
			err = native.ErrTransportCloseUnknown
			if cause, ok := value.(error); ok {
				err = errors.Join(err, cause)
			}
		}
		t.mu.Lock()
		if err != nil {
			t.closeErr = errors.Join(t.closeErr, err)
		}
		t.closeWorkers--
		t.signalCloseLocked()
		t.releaseCloseCustodyLocked()
		t.mu.Unlock()
	}()
	err := fn()
	t.mu.Lock()
	if err != nil {
		t.closeErr = errors.Join(t.closeErr, err)
		t.signalCloseLocked()
	}
	t.mu.Unlock()
	returned = true
}

func NewHTTPClient(cfg HTTPClientConfig) (*http.Client, error) {
	t, err := NewTransport(cfg)
	if err != nil {
		return nil, err
	}
	timeout := cfg.Timeout
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	return &http.Client{Transport: t, Timeout: timeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}, nil
}
func NewTransport(cfg HTTPClientConfig) (*Transport, error) {
	if cfg.Gate == nil || cfg.EdgeID == "" || cfg.TLS.Server {
		return nil, ErrDenied
	}
	u, err := url.Parse(cfg.Origin)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Host == "" || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || u.Hostname() != cfg.TLS.PeerSAN {
		return nil, ErrDenied
	}
	if _, _, err = net.SplitHostPort(cfg.Address); err != nil {
		return nil, ErrDenied
	}
	if cfg.MaxConnections == 0 {
		cfg.MaxConnections = 16
	}
	if cfg.MaxConnections < 1 || cfg.MaxConnections > 64 {
		return nil, ErrBounds
	}
	if cfg.IdleTTL == 0 {
		cfg.IdleTTL = time.Minute
	}
	if cfg.IdleTTL <= 0 || cfg.IdleTTL > 5*time.Minute {
		return nil, ErrBounds
	}
	if cfg.MaxResponseBytes == 0 {
		cfg.MaxResponseBytes = 16 << 20
	}
	if cfg.MaxResponseBytes < 1 || cfg.MaxResponseBytes > 16<<20 {
		return nil, ErrBounds
	}
	tlsContext, err := native.NewContext(cfg.TLS)
	if err != nil {
		return nil, err
	}
	return &Transport{tls: tlsContext, gate: cfg.Gate, edge: cfg.EdgeID, address: cfg.Address, origin: u.Host, idleTTL: cfg.IdleTTL, maxResponse: cfg.MaxResponseBytes, slots: make(chan struct{}, cfg.MaxConnections), all: make(map[*native.Conn]bool)}, nil
}
func proxyIdentityHeader(h http.Header) bool {
	for k := range h {
		k = strings.ToLower(k)
		if k == "forwarded" || k == "x-client-cert" || k == "x-client-dn" || strings.HasPrefix(k, "x-forwarded-") || strings.HasPrefix(k, "x-ssl-") || strings.HasPrefix(k, "x-tls-") || strings.HasPrefix(k, "x-ynx-peer-") || strings.HasPrefix(k, "x-ynx-service-") {
			return true
		}
	}
	return false
}
func (t *Transport) RoundTrip(req *http.Request) (*http.Response, error) {
	return t.roundTrip(req, nil)
}

// prepare runs only after this exact native connection has passed its service
// gate. Its returned wire is sent on that same connection, never another pool
// member. The public http.RoundTripper path has no prepare capability.
func (t *Transport) roundTrip(req *http.Request, prepare func(context.Context, *native.Conn) (WireRequest, error)) (*http.Response, error) {
	if req == nil {
		return nil, ErrDenied
	}
	if req.Body != nil {
		defer req.Body.Close()
	}
	if req.URL == nil || req.URL.Scheme != "https" || req.URL.Host != t.origin || req.URL.User != nil || (req.Host != "" && req.Host != t.origin) || req.URL.Fragment != "" || proxyIdentityHeader(req.Header) || req.Header.Get("Upgrade") != "" || req.Method == http.MethodConnect {
		return nil, ErrDenied
	}
	if err := req.Context().Err(); err != nil {
		return nil, err
	}
	select {
	case t.slots <- struct{}{}:
	case <-req.Context().Done():
		return nil, req.Context().Err()
	}
	release := func() { <-t.slots }
	p, err := t.acquire(req.Context())
	if err != nil {
		release()
		return nil, err
	}
	if _, err = t.gate.AuthenticateServicePeer(req.Context(), p.conn, t.edge, req.Method, req.URL.EscapedPath()); err != nil {
		t.discard(p)
		release()
		return nil, err
	}
	deadline := time.Now().Add(30 * time.Second)
	if d, ok := req.Context().Deadline(); ok && d.Before(deadline) {
		deadline = d
	}
	_ = p.conn.SetDeadline(deadline)
	stop := context.AfterFunc(req.Context(), func() { t.discard(p) })
	fail := func(err error) (*http.Response, error) {
		stop()
		closeErr := t.discard(p)
		release()
		return nil, errors.Join(err, closeErr)
	}
	clone := req.Clone(req.Context())
	clone.RequestURI = ""
	clone.Close = false
	if prepare != nil {
		wire, e := prepare(req.Context(), p.conn)
		if e != nil {
			return fail(e)
		}
		clone.Body = io.NopCloser(bytes.NewReader(wire.Body))
		defer clone.Body.Close()
		clone.ContentLength = int64(len(wire.Body))
		clone.GetBody = nil
		if wire.ContentType != "" {
			clone.Header.Set("Content-Type", wire.ContentType)
		}
		// The original SDK/Auth preparation may have waited on authority. A
		// revoked/expired/cancelled channel must not emit its prepared body.
		if e = req.Context().Err(); e != nil {
			return fail(e)
		}
		if _, e = t.gate.AuthenticateServicePeer(req.Context(), p.conn, t.edge, req.Method, req.URL.EscapedPath()); e != nil {
			return fail(e)
		}
	}
	t.mu.Lock()
	closing, priorCloseErr := t.closed, t.closeErr
	t.mu.Unlock()
	if closing || priorCloseErr != nil {
		return fail(errors.Join(ErrUnavailable, priorCloseErr))
	}
	if err = markDispatchPossible(req.Context()); err != nil {
		return fail(err)
	}
	if err = clone.Write(p.conn); err != nil {
		return fail(err)
	}
	var resp *http.Response
	p.budget.remaining = 64 << 10
	for i := 0; i < 8; i++ {
		resp, err = http.ReadResponse(p.reader, clone)
		if err != nil {
			return fail(err)
		}
		if resp.StatusCode >= 200 || resp.StatusCode == 101 {
			break
		}
		_ = resp.Body.Close()
	}
	if resp == nil || resp.StatusCode < 200 || resp.StatusCode == 101 {
		return fail(ErrDenied)
	}
	p.budget.remaining = t.maxResponse + (64 << 10)
	if resp.ContentLength > t.maxResponse {
		stop()
		closeErr := t.discard(p)
		_ = resp.Body.Close()
		release()
		return nil, errors.Join(ErrBounds, closeErr)
	}
	body := &pooledBody{body: resp.Body, remaining: t.maxResponse, finish: func(reuse bool) {
		stop()
		if reuse && !resp.Close && req.Context().Err() == nil && p.reader.Buffered() == 0 {
			t.put(p)
		} else {
			t.discard(p)
		}
		release()
	}, abort: func() { t.discard(p) }}
	resp.Body = body
	return resp, nil
}
func (t *Transport) acquire(ctx context.Context) (*pooledConn, error) {
	t.mu.Lock()
	if t.closed || t.closeErr != nil {
		err := errors.Join(ErrUnavailable, t.closeErr)
		t.mu.Unlock()
		return nil, err
	}
	t.acquiring++
	returned := false
	defer func() {
		value := recover()
		t.mu.Lock()
		if !returned {
			t.closeErr = errors.Join(t.closeErr, native.ErrTransportCloseUnknown)
			if cause, ok := value.(error); ok {
				t.closeErr = errors.Join(t.closeErr, cause)
			}
			closingTransportCustody.Lock()
			closingTransportCustody.live[t] = struct{}{}
			closingTransportCustody.Unlock()
		}
		t.acquiring--
		t.signalCloseLocked()
		t.releaseCloseCustodyLocked()
		t.mu.Unlock()
		if value != nil {
			panic(value)
		}
	}()
	var p *pooledConn
	if len(t.idle) > 0 {
		p = t.idle[len(t.idle)-1]
		t.idle = t.idle[:len(t.idle)-1]
	}
	t.mu.Unlock()
	result, err := t.acquireStarted(ctx, p)
	returned = true
	return result, err
}

func (t *Transport) acquireStarted(ctx context.Context, p *pooledConn) (*pooledConn, error) {
	if p != nil {
		if time.Now().Before(p.until) {
			t.mu.Lock()
			closed := t.closed || t.closeErr != nil
			closeErr := t.closeErr
			t.mu.Unlock()
			if closed {
				return nil, errors.Join(ErrUnavailable, closeErr)
			}
			return p, nil
		}
		t.discard(p)
	}
	t.mu.Lock()
	if t.closed || t.closeErr != nil {
		err := errors.Join(ErrUnavailable, t.closeErr)
		t.mu.Unlock()
		return nil, err
	}
	if !t.reserveDialLocked() {
		t.mu.Unlock()
		return nil, ErrBounds
	}
	t.mu.Unlock()
	reserved := true
	returned := false
	defer func() {
		value := recover()
		t.finishDialReservation(reserved, returned, value)
		if value != nil {
			panic(value)
		}
	}()
	result, dialErr := func() (*pooledConn, error) {
		raw, err := (&net.Dialer{Timeout: 10 * time.Second}).DialContext(ctx, "tcp", t.address)
		if err != nil {
			return nil, err
		}
		owned, err := native.OwnTransport(raw)
		if err != nil {
			if owned != nil {
				closeErr := finishOriginalOwnerClose(owned)
				t.noteCloseError(closeErr)
				err = errors.Join(err, closeErr)
			}
			return nil, err
		}
		conn, err := t.tls.Client(ctx, owned)
		if err != nil {
			var closeErr error
			if conn != nil {
				closeErr = finishOriginalConnClose(conn)
			} else {
				closeErr = finishOriginalOwnerClose(owned)
			}
			t.noteCloseError(closeErr)
			err = errors.Join(err, closeErr)
			return nil, err
		}
		t.mu.Lock()
		if t.closed || t.closeErr != nil {
			priorErr := t.closeErr
			t.mu.Unlock()
			closeErr := finishOriginalConnClose(conn)
			t.noteCloseError(closeErr)
			return nil, errors.Join(ErrUnavailable, priorErr, closeErr)
		}
		t.all[conn] = true
		t.dialReservations--
		reserved = false
		t.mu.Unlock()
		budget := &wireBudget{reader: conn}
		return &pooledConn{conn: conn, reader: bufio.NewReaderSize(budget, 32<<10), budget: budget}, nil
	}()
	returned = true
	return result, dialErr
}
func (t *Transport) put(p *pooledConn) {
	t.mu.Lock()
	if t.closed || t.closeErr != nil {
		t.mu.Unlock()
		t.discard(p)
		return
	}
	t.acquiring++
	t.mu.Unlock()
	returned := false
	defer func() {
		value := recover()
		t.mu.Lock()
		if !returned {
			t.closeErr = errors.Join(t.closeErr, native.ErrTransportCloseUnknown)
			if cause, ok := value.(error); ok {
				t.closeErr = errors.Join(t.closeErr, cause)
			}
			closingTransportCustody.Lock()
			closingTransportCustody.live[t] = struct{}{}
			closingTransportCustody.Unlock()
		}
		t.acquiring--
		t.signalCloseLocked()
		t.releaseCloseCustodyLocked()
		t.mu.Unlock()
		if value != nil {
			panic(value)
		}
	}()
	t.putStarted(p)
	returned = true
}

func (t *Transport) putStarted(p *pooledConn) {
	until := time.Now().Add(t.idleTTL)
	if err := p.conn.SetDeadline(until); err != nil {
		t.discard(p)
		return
	}
	t.mu.Lock()
	if t.closed || t.closeErr != nil {
		t.mu.Unlock()
		t.discard(p)
		return
	}
	p.until = until
	t.idle = append(t.idle, p)
	t.mu.Unlock()
}
func (t *Transport) discard(p *pooledConn) error {
	t.mu.Lock()
	selected := t.reserveRetirementLocked(p.conn)
	priorErr := t.closeErr
	t.mu.Unlock()
	if !selected {
		return errors.Join(priorErr, native.ErrTransportClosePending)
	}
	t.closeWorker(func() error { return t.retireConnection(p.conn) })
	t.mu.Lock()
	err := t.closeErr
	t.mu.Unlock()
	return err
}
func (t *Transport) CloseIdleConnections() {
	t.mu.Lock()
	idle := t.idle
	t.idle = nil
	t.mu.Unlock()
	for _, p := range idle {
		t.discard(p)
	}
}
func (t *Transport) Close() error {
	t.mu.Lock()
	if t.closed {
		err := t.closeStatusLocked()
		t.mu.Unlock()
		return err
	}
	t.closed = true
	t.idle = nil
	var selected []*native.Conn
	for conn := range t.all {
		if t.reserveRetirementLocked(conn) {
			selected = append(selected, conn)
		}
	}
	t.closeWorkers++ // original TLS Context close
	closingTransportCustody.Lock()
	closingTransportCustody.live[t] = struct{}{}
	closingTransportCustody.Unlock()
	t.mu.Unlock()
	for _, c := range selected {
		conn := c
		go t.closeWorker(func() error { return t.retireConnection(conn) })
	}
	go t.closeWorker(t.tls.Close)
	t.mu.Lock()
	err := t.closeStatusLocked()
	t.mu.Unlock()
	return err
}

// CloseContext starts the same one-time retirement as Close and waits only
// for its registered socket and acquisition operations. A deadline does not
// repeat or change the original close. It does not witness arbitrary response
// body or product callback retirement.
func (t *Transport) CloseContext(ctx context.Context) error {
	if ctx == nil {
		return ErrDenied
	}
	done := ctx.Done()
	_ = t.Close()
	for {
		t.mu.Lock()
		if t.acquiring == 0 && t.closeWorkers == 0 {
			err := t.closeErr
			t.mu.Unlock()
			return err
		}
		if t.closeNotify == nil {
			t.closeNotify = make(chan struct{})
		}
		notify := t.closeNotify
		t.mu.Unlock()
		select {
		case <-notify:
		case <-done:
			err := ctx.Err()
			if err == nil {
				err = context.Canceled
			}
			t.mu.Lock()
			result := errors.Join(t.closeStatusLocked(), err)
			t.mu.Unlock()
			return result
		}
	}
}

type pooledBody struct {
	body      io.ReadCloser
	remaining int64
	once      sync.Once
	finish    func(bool)
	abort     func()
}

func (b *pooledBody) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	if b.remaining < 0 {
		return 0, ErrBounds
	}
	if int64(len(p)) > b.remaining+1 {
		p = p[:b.remaining+1]
	}
	n, err := b.body.Read(p)
	b.remaining -= int64(n)
	if b.remaining < 0 {
		b.once.Do(func() { b.abort(); _ = b.body.Close(); b.finish(false) })
		return 0, ErrBounds
	}
	if err == io.EOF {
		b.once.Do(func() { _ = b.body.Close(); b.finish(true) })
	} else if err != nil {
		b.once.Do(func() { b.abort(); _ = b.body.Close(); b.finish(false) })
	}
	return n, err
}
func (b *pooledBody) Close() error {
	var err error
	b.once.Do(func() {
		b.abort()
		err = b.body.Close()
		b.finish(false)
	})
	return err
}

type HTTPServerConfig struct {
	TLS     native.Config
	Gate    *Gate
	EdgeID  string
	Handler http.Handler
}
type HTTPServer struct {
	tls    *native.Context
	gate   *Gate
	edge   string
	server *http.Server
}
type connKey struct{}

func NewHTTPServer(cfg HTTPServerConfig) (*HTTPServer, error) {
	if !cfg.TLS.Server || cfg.Gate == nil || cfg.EdgeID == "" || cfg.Handler == nil {
		return nil, ErrDenied
	}
	tlsContext, err := native.NewContext(cfg.TLS)
	if err != nil {
		return nil, err
	}
	s := &HTTPServer{tls: tlsContext, gate: cfg.Gate, edge: cfg.EdgeID}
	s.server = &http.Server{ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 30 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: time.Minute, MaxHeaderBytes: 64 << 10, ConnContext: func(ctx context.Context, c net.Conn) context.Context { return context.WithValue(ctx, connKey{}, c) }, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, ok := r.Context().Value(connKey{}).(*pendingConn)
		if !ok || proxyIdentityHeader(r.Header) || r.Method == http.MethodConnect || r.Header.Get("Upgrade") != "" {
			http.Error(w, "service peer denied", http.StatusForbidden)
			return
		}
		conn, err := c.secure()
		if err != nil {
			http.Error(w, "service peer denied", http.StatusForbidden)
			return
		}
		if _, err = s.gate.AuthenticateServicePeer(r.Context(), conn, s.edge, r.Method, r.URL.EscapedPath()); err != nil {
			http.Error(w, "service peer denied", http.StatusForbidden)
			return
		}
		cfg.Handler.ServeHTTP(w, withServiceChannel(r, conn, s.gate, s.edge))
	})}
	return s, nil
}
func (s *HTTPServer) Serve(l net.Listener) error {
	return s.server.Serve(&secureListener{Listener: l, owner: s})
}
func (s *HTTPServer) Shutdown(ctx context.Context) error {
	err := s.server.Shutdown(ctx)
	if err == nil {
		return s.tls.Close()
	}
	return err
}
func (s *HTTPServer) Close() error { err := s.server.Close(); _ = s.tls.Close(); return err }

type secureListener struct {
	net.Listener
	owner *HTTPServer
}

func (l *secureListener) Accept() (net.Conn, error) {
	c, err := l.Listener.Accept()
	if err != nil {
		return nil, err
	}
	owned, err := native.OwnTransport(c)
	if err != nil {
		if owned != nil {
			err = errors.Join(err, owned.Close())
		}
		return nil, err
	}
	return &pendingConn{raw: owned, owner: l.owner}, nil
}

type pendingConn struct {
	raw                         net.Conn // always the original *native.OwnedTransport
	owner                       *HTTPServer
	once                        sync.Once
	mu                          sync.Mutex
	deadlineMu                  sync.Mutex
	tls                         *native.Conn
	err                         error
	closed                      bool
	handshakeStarted            bool
	handshakeReturned           bool
	handshakeAbnormal           bool
	closeInFlight               int
	closeAbnormal               bool
	readDeadline, writeDeadline time.Time
}

// If handshake unwinds without returning, retain the original pending socket
// and any native connection; neither can be declared closed or retried.
var pendingConnUnknownCustody = struct {
	sync.Mutex
	live map[*pendingConn]struct{}
}{live: make(map[*pendingConn]struct{})}

func (c *pendingConn) secure() (*native.Conn, error) {
	return c.secureWith(func() (*native.Conn, error) {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return c.owner.tls.Server(ctx, c.raw)
	})
}

func (c *pendingConn) secureWith(handshake func() (*native.Conn, error)) (*native.Conn, error) {
	c.mu.Lock()
	c.handshakeStarted = true
	c.mu.Unlock()
	c.once.Do(func() {
		returned := false
		defer func() {
			if !returned {
				value := recover()
				first := native.ErrTransportCloseUnknown
				if cause, ok := value.(error); ok {
					first = errors.Join(first, cause)
				}
				c.mu.Lock()
				c.err = errors.Join(c.err, first)
				c.handshakeAbnormal = true
				c.mu.Unlock()
				pendingConnUnknownCustody.Lock()
				pendingConnUnknownCustody.live[c] = struct{}{}
				pendingConnUnknownCustody.Unlock()
			} else {
				c.mu.Lock()
				c.handshakeReturned = true
				c.mu.Unlock()
				c.releaseCloseCustody()
			}
		}()
		conn, err := handshake()
		c.mu.Lock()
		if err == nil && c.closed {
			err = net.ErrClosed
		}
		c.tls = conn
		c.mu.Unlock()
		if err == nil && conn == nil {
			err = ErrDenied
		}
		if err == nil {
			// Native handshake deadlines are local to the handshake. Restore the
			// latest outer net/http limits without blocking Close on I/O.
			err = c.restoreDeadlines()
		}
		c.mu.Lock()
		closed := c.closed
		c.mu.Unlock()
		if err == nil && closed {
			err = net.ErrClosed
		}
		if err != nil {
			c.mu.Lock()
			c.err = errors.Join(c.err, err)
			c.mu.Unlock()
			// No socket/native Close runs under the pending-connection lock.
			var closeErr error
			if conn != nil {
				closeErr = conn.Close()
			} else {
				closeErr = c.raw.Close()
			}
			if closeErr != nil {
				c.mu.Lock()
				c.err = errors.Join(c.err, closeErr)
				c.mu.Unlock()
			}
		}
		returned = true
	})
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.err != nil {
		return nil, c.err
	}
	if c.closed {
		return nil, net.ErrClosed
	}
	return c.tls, c.err
}

func (c *pendingConn) restoreDeadlines() error {
	c.deadlineMu.Lock()
	defer c.deadlineMu.Unlock()
	c.mu.Lock()
	readDeadline, writeDeadline := c.readDeadline, c.writeDeadline
	c.mu.Unlock()
	if err := c.raw.SetReadDeadline(readDeadline); err != nil {
		return err
	}
	return c.raw.SetWriteDeadline(writeDeadline)
}
func (c *pendingConn) Read(p []byte) (int, error) {
	conn, err := c.secure()
	if err != nil {
		return 0, err
	}
	return conn.Read(p)
}
func (c *pendingConn) Write(p []byte) (int, error) {
	conn, err := c.secure()
	if err != nil {
		return 0, err
	}
	return conn.Write(p)
}
func (c *pendingConn) Close() (out error) {
	c.mu.Lock()
	c.closed = true
	c.closeInFlight++
	conn := c.tls
	c.mu.Unlock()
	pendingConnUnknownCustody.Lock()
	pendingConnUnknownCustody.live[c] = struct{}{}
	pendingConnUnknownCustody.Unlock()
	returned := false
	defer func() {
		if !returned {
			value := recover()
			first := native.ErrTransportCloseUnknown
			if cause, ok := value.(error); ok {
				first = errors.Join(first, cause)
			}
			c.mu.Lock()
			c.err = errors.Join(c.err, first)
			c.closeAbnormal = true
			out = c.err
			c.mu.Unlock()
		}
		c.mu.Lock()
		c.closeInFlight--
		c.mu.Unlock()
		c.releaseCloseCustody()
	}()
	closeErr := c.raw.Close()
	if conn != nil {
		err := conn.Close()
		c.owner.gate.ForgetConnection(conn)
		out = errors.Join(closeErr, err)
	} else {
		out = closeErr
	}
	c.mu.Lock()
	if out != nil {
		c.err = errors.Join(c.err, out)
	}
	if c.err != nil {
		out = c.err
	} else if c.handshakeAbnormal || c.closeAbnormal {
		out = native.ErrTransportCloseUnknown
	}
	c.mu.Unlock()
	returned = true
	return out
}

func (c *pendingConn) releaseCloseCustody() {
	c.mu.Lock()
	closed, started, returned, abnormal, conn := c.closed, c.handshakeStarted, c.handshakeReturned, c.handshakeAbnormal, c.tls
	closing, closeAbnormal := c.closeInFlight, c.closeAbnormal
	c.mu.Unlock()
	if !closed || abnormal || closeAbnormal || closing != 0 || (started && !returned) {
		return
	}
	owner, ok := c.raw.(*native.OwnedTransport)
	if !ok || !owner.CloseStatus().Confirmed {
		return
	}
	if conn != nil && !conn.CloseStatus().NativeReleased {
		return
	}
	// Recheck under the state lock: another Close may have started since the
	// physical observations. Its original callback must remain in custody.
	c.mu.Lock()
	if c.closed && c.closeInFlight == 0 && !c.closeAbnormal && !c.handshakeAbnormal && (!c.handshakeStarted || c.handshakeReturned) && c.tls == conn {
		pendingConnUnknownCustody.Lock()
		delete(pendingConnUnknownCustody.live, c)
		pendingConnUnknownCustody.Unlock()
	}
	c.mu.Unlock()
}
func (c *pendingConn) LocalAddr() net.Addr  { return c.raw.LocalAddr() }
func (c *pendingConn) RemoteAddr() net.Addr { return c.raw.RemoteAddr() }
func (c *pendingConn) SetDeadline(t time.Time) error {
	c.deadlineMu.Lock()
	defer c.deadlineMu.Unlock()
	c.mu.Lock()
	c.readDeadline = t
	c.writeDeadline = t
	c.mu.Unlock()
	return c.raw.SetDeadline(t)
}
func (c *pendingConn) SetReadDeadline(t time.Time) error {
	c.deadlineMu.Lock()
	defer c.deadlineMu.Unlock()
	c.mu.Lock()
	c.readDeadline = t
	c.mu.Unlock()
	return c.raw.SetReadDeadline(t)
}
func (c *pendingConn) SetWriteDeadline(t time.Time) error {
	c.deadlineMu.Lock()
	defer c.deadlineMu.Unlock()
	c.mu.Lock()
	c.writeDeadline = t
	c.mu.Unlock()
	return c.raw.SetWriteDeadline(t)
}

var _ http.RoundTripper = (*Transport)(nil)
var _ net.Conn = (*pendingConn)(nil)
