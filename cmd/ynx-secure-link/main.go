// ynx-secure-link is a fixed service-edge proxy. Its ingress speaks native S3
// mTLS and forwards to one private local Unix socket. Its egress accepts one OS
// principal over a private socket and speaks native S3 to one fixed service.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/securelink"
	"github.com/JiahaoAlbus/YNX-Chain/internal/securelink/native"
)

type config struct {
	Mode        string            `json:"mode"`
	TLS         native.Config     `json:"tls"`
	Policy      securelink.Policy `json:"policy"`
	EdgeID      string            `json:"edgeId"`
	ListenTCP   string            `json:"listenTCP"`
	ListenUnix  string            `json:"listenUnix"`
	PeerUID     *uint32           `json:"peerUID"`
	BackendUnix string            `json:"backendUnix"`
	BackendUID  *uint32           `json:"backendUID"`
	Address     string            `json:"address"`
	Origin      string            `json:"origin"`
}

func readConfig(path string) (config, error) {
	var cfg config
	if path == "" {
		return cfg, errors.New("-config is required")
	}
	f, err := os.Open(path)
	if err != nil {
		return cfg, err
	}
	defer f.Close()
	wire, err := io.ReadAll(io.LimitReader(f, (1<<20)+1))
	if err != nil {
		return cfg, err
	}
	if len(wire) > 1<<20 {
		return cfg, securelink.ErrBounds
	}
	d := json.NewDecoder(bytes.NewReader(wire))
	d.DisallowUnknownFields()
	if err = d.Decode(&cfg); err != nil {
		return cfg, err
	}
	var extra any
	if d.Decode(&extra) != io.EOF {
		return cfg, errors.New("config must contain one JSON object")
	}
	return cfg, nil
}
func main() {
	path := flag.String("config", "", "service-edge configuration file (paths only, no private key bytes)")
	flag.Parse()
	cfg, err := readConfig(*path)
	if err == nil {
		err = run(cfg)
	}
	if err != nil {
		log.Printf("secure link stopped: %v", err)
		os.Exit(1)
	}
}

type closeContextTransport interface {
	CloseContext(context.Context) error
}

func closeOriginalTransport(transport closeContextTransport, prior error) (result error) {
	closeCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	returned := false
	defer func() {
		if !returned {
			result = errors.Join(prior, egressInterrupted(recover()))
		}
	}()
	err := transport.CloseContext(closeCtx)
	returned = true
	return errors.Join(prior, err)
}

type egressPanic struct{ value any }

func (*egressPanic) Error() string { return "secure link: original shutdown callback panicked" }

func egressInterrupted(value any) error {
	if cause, ok := value.(error); ok {
		return errors.Join(cause, securelink.ErrUnavailable)
	}
	if value != nil {
		return errors.Join(&egressPanic{value: value}, securelink.ErrUnavailable)
	}
	return securelink.ErrUnavailable
}

// An unresolved shutdown retains the original server, listener, and transport
// for this process lifetime. A timeout is not a handler or socket close witness.
type egressShutdownOwner struct {
	mu                              sync.Mutex
	server                          *http.Server
	listener                        net.Listener
	transport                       closeContextTransport
	serveReturned, shutdownReturned bool
	shutdownSelected                bool
	serveErr, shutdownErr, first    error
}

// beginShutdown freezes any Serve result already observed before this owner's
// shutdown selection, even if ctx.Done and the Serve channel are both ready.
func (o *egressShutdownOwner) beginShutdown() (bool, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.shutdownSelected {
		return false, securelink.ErrUnavailable
	}
	o.shutdownSelected = true
	if o.serveReturned {
		return true, o.serveErr
	}
	return false, nil
}

func (o *egressShutdownOwner) observeServe(err error) {
	o.mu.Lock()
	o.serveReturned, o.serveErr = true, err
	o.mu.Unlock()
}

var egressShutdownCustody = struct {
	sync.Mutex
	live map[*egressShutdownOwner]struct{}
}{live: make(map[*egressShutdownOwner]struct{})}

func retainEgressShutdown(owner *egressShutdownOwner) {
	egressShutdownCustody.Lock()
	egressShutdownCustody.live[owner] = struct{}{}
	egressShutdownCustody.Unlock()
}

func egressAsyncResult(result chan<- error, fn func() error, record func(error)) {
	returned := false
	defer func() {
		if !returned {
			err := egressInterrupted(recover())
			record(err)
			result <- err
		}
	}()
	err := fn()
	returned = true
	record(err)
	result <- err
}

// serveEgress owns the same listener and proxy server through their actual
// shutdown. serveListener may wrap originalListener, but never replace it.
func serveEgress(ctx context.Context, server *http.Server, serveListener, originalListener net.Listener, transport closeContextTransport, timeout time.Duration) (result error) {
	owner := &egressShutdownOwner{server: server, listener: originalListener, transport: transport}
	retainEgressShutdown(owner)
	returned := false
	defer func() {
		if !returned {
			cause := egressInterrupted(recover())
			owner.mu.Lock()
			owner.first = errors.Join(owner.first, cause)
			result = owner.first
			owner.mu.Unlock()
		}
	}()
	serveResult := make(chan error, 1)
	go egressAsyncResult(serveResult, func() error { return server.Serve(serveListener) }, owner.observeServe)
	var prior error
	select {
	case <-serveResult:
	case <-ctx.Done():
	}
	// The same lock serializes Serve observation and our shutdown selection.
	// A pre-selection ErrServerClosed is an error, not our shutdown witness.
	serveReturned, prior := owner.beginShutdown()

	shutdownCtx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	shutdownResult := make(chan error, 1)
	go egressAsyncResult(shutdownResult, func() error { return server.Shutdown(shutdownCtx) }, func(err error) {
		owner.mu.Lock()
		owner.shutdownReturned, owner.shutdownErr = true, err
		owner.mu.Unlock()
	})
	shutdownReturned := false
	var shutdownErr error
	select {
	case shutdownErr = <-shutdownResult:
		shutdownReturned = true
	case <-shutdownCtx.Done():
		// A result already observed at the boundary keeps its actual error.
		select {
		case shutdownErr = <-shutdownResult:
			shutdownReturned = true
		default:
			shutdownErr = shutdownCtx.Err()
		}
	}
	prior = errors.Join(prior, shutdownErr)
	if !serveReturned {
		select {
		case err := <-serveResult:
			serveReturned = true
			if !errors.Is(err, http.ErrServerClosed) {
				prior = errors.Join(prior, err)
			}
		default:
			select {
			case err := <-serveResult:
				serveReturned = true
				if !errors.Is(err, http.ErrServerClosed) {
					prior = errors.Join(prior, err)
				}
			case <-shutdownCtx.Done():
				prior = errors.Join(prior, shutdownCtx.Err())
			}
		}
	}
	listenerStatus, listenerErr := securelink.InspectOriginalPrivateListener(originalListener)
	if listenerErr == nil && !listenerStatus.CloseConfirmed {
		listenerErr = listenerStatus.FirstError
		if listenerErr == nil {
			listenerErr = securelink.ErrOriginalPrivateListenerCloseUnknown
		}
	}
	prior = errors.Join(prior, listenerErr)
	owner.mu.Lock()
	owner.first = prior
	owner.mu.Unlock()
	transportErr := closeOriginalTransport(transport, nil)
	result = errors.Join(prior, transportErr)
	owner.mu.Lock()
	owner.first = result
	owner.mu.Unlock()
	if serveReturned && shutdownReturned && shutdownErr == nil && listenerErr == nil && transportErr == nil {
		egressShutdownCustody.Lock()
		delete(egressShutdownCustody.live, owner)
		egressShutdownCustody.Unlock()
	}
	returned = true
	return result
}

func run(cfg config) (resultErr error) {
	gate, err := securelink.NewGate(cfg.Policy)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	switch cfg.Mode {
	case "egress":
		if cfg.PeerUID == nil || cfg.TLS.Server || cfg.ListenUnix == "" || cfg.ListenTCP != "" || cfg.BackendUnix != "" {
			return securelink.ErrDenied
		}
		transport, err := securelink.NewTransport(securelink.HTTPClientConfig{TLS: cfg.TLS, Gate: gate, EdgeID: cfg.EdgeID, Address: cfg.Address, Origin: cfg.Origin})
		if err != nil {
			return err
		}
		handedOff := false
		defer func() {
			if !handedOff {
				resultErr = closeOriginalTransport(transport, resultErr)
			}
		}()
		origin, err := url.Parse(cfg.Origin)
		if err != nil {
			return err
		}
		proxy := fixedProxy(origin, transport)
		listener, err := securelink.ListenPrivateWithCloseWitness(cfg.ListenUnix, *cfg.PeerUID)
		if err != nil {
			if listener != nil {
				// The constructor has already selected this original Close.
				// Preserve its ambiguous partial instead of retrying it.
				retainEgressShutdown(&egressShutdownOwner{listener: listener, transport: transport})
			}
			return err
		}
		server := &http.Server{Handler: proxy, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 30 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: time.Minute, MaxHeaderBytes: 64 << 10}
		handedOff = true
		return serveEgress(ctx, server, listener, listener, transport, 5*time.Second)
	case "ingress":
		if cfg.BackendUID == nil || !cfg.TLS.Server || cfg.ListenTCP == "" || cfg.ListenUnix != "" || cfg.Origin != "" || cfg.Address != "" {
			return securelink.ErrDenied
		}
		backend, err := securelink.NewIPCBackend(cfg.BackendUnix, *cfg.BackendUID)
		if err != nil {
			return err
		}
		defer backend.CloseIdleConnections()
		server, err := securelink.NewHTTPServer(securelink.HTTPServerConfig{TLS: cfg.TLS, Gate: gate, EdgeID: cfg.EdgeID, Handler: fixedProxy(&url.URL{Scheme: "http", Host: "edge-private-ipc"}, backend)})
		if err != nil {
			return err
		}
		defer server.Close()
		listener, err := net.Listen("tcp", cfg.ListenTCP)
		if err != nil {
			return err
		}
		defer listener.Close()
		go func() {
			<-ctx.Done()
			shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_ = server.Shutdown(shutdown)
		}()
		err = server.Serve(listener)
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	default:
		return fmt.Errorf("%w: mode must be ingress or egress", securelink.ErrDenied)
	}
}
func fixedProxy(target *url.URL, transport http.RoundTripper) http.Handler {
	proxy := &httputil.ReverseProxy{Transport: transport, Rewrite: func(p *httputil.ProxyRequest) {
		p.Out.URL.Scheme = target.Scheme
		p.Out.URL.Host = target.Host
		p.Out.Host = target.Host
		p.Out.Header.Del("Forwarded")
		p.Out.Header.Del("X-Forwarded-For")
		p.Out.Header.Del("X-Forwarded-Host")
		p.Out.Header.Del("X-Forwarded-Proto")
	}, ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
		http.Error(w, "protected service unavailable; reconcile original operation before retry", http.StatusBadGateway)
	}}
	return proxy
}
