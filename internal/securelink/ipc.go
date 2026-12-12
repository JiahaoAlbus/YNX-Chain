//go:build linux || darwin

package securelink

import (
	"context"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"syscall"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/securelink/native"
)

// authorityPrivateDialAttempt is created and retained by the original
// ingress request before dialing. It keeps the exact Unix socket even if the
// subsequent peer check or close never returns.
type authorityPrivateDialAttempt struct {
	mu                      sync.Mutex
	started, returned, stop bool
	dialSelected            bool
	dialUnknown             bool
	raw                     net.Conn
	unix                    *net.UnixConn
	owner                   *native.OwnedTransport
	openErr                 error
	openDone                chan struct{}
	requestOnce             sync.Once
}

var authorityPrivateDialCustody = struct {
	sync.Mutex
	live map[*authorityPrivateDialAttempt]struct{}
}{live: make(map[*authorityPrivateDialAttempt]struct{})}

func newAuthorityPrivateDialAttempt() *authorityPrivateDialAttempt {
	a := &authorityPrivateDialAttempt{openDone: make(chan struct{})}
	authorityPrivateDialCustody.Lock()
	authorityPrivateDialCustody.live[a] = struct{}{}
	authorityPrivateDialCustody.Unlock()
	return a
}

func (a *authorityPrivateDialAttempt) releaseIfConfirmed() {
	a.mu.Lock()
	returned, raw, owner, dialUnknown := a.returned, a.raw, a.owner, a.dialUnknown
	a.mu.Unlock()
	if !returned || dialUnknown {
		return
	}
	if raw != nil && (owner == nil || !owner.CloseStatus().Confirmed) {
		return
	}
	authorityPrivateDialCustody.Lock()
	delete(authorityPrivateDialCustody.live, a)
	authorityPrivateDialCustody.Unlock()
}

func (a *authorityPrivateDialAttempt) open(ctx context.Context, path string, uid uint32) (result *net.UnixConn, err error) {
	return a.openWithOps(ctx, path, uid, authorityPrivateDialOps{
		dial: func(ctx context.Context, path string) (net.Conn, error) {
			return (&net.Dialer{Timeout: 5 * time.Second}).DialContext(ctx, "unix", path)
		},
		own:  native.OwnTransport,
		peer: checkPeerUID,
	})
}

// Injection is per attempt; production always supplies the original dial,
// socket owner and OS peer check above.
type authorityPrivateDialOps struct {
	dial       func(context.Context, string) (net.Conn, error)
	own        func(net.Conn) (*native.OwnedTransport, error)
	peer       func(net.Conn, uint32) error
	beforeDial func()
}

func (a *authorityPrivateDialAttempt) openWithOps(ctx context.Context, path string, uid uint32, ops authorityPrivateDialOps) (result *net.UnixConn, err error) {
	a.mu.Lock()
	if a.started {
		a.mu.Unlock()
		return nil, ErrDenied
	}
	a.started = true
	a.mu.Unlock()
	returned := false
	defer func() {
		if !returned {
			value := recover()
			err = native.ErrTransportCloseUnknown
			if cause, ok := value.(error); ok {
				err = errors.Join(err, cause)
			}
		}
		a.mu.Lock()
		a.returned = returned
		a.openErr = err
		stop := a.stop
		a.mu.Unlock()
		close(a.openDone)
		if returned && stop {
			err = errors.Join(err, ErrDenied, a.close())
			result = nil
		}
		a.releaseIfConfirmed()
	}()
	result, err = func() (*net.UnixConn, error) {
		if ops.dial == nil || ops.own == nil || ops.peer == nil {
			return nil, ErrDenied
		}
		a.mu.Lock()
		stopped := a.stop
		a.mu.Unlock()
		if stopped {
			return nil, ErrDenied
		}
		if err := privateParent(path, uid); err != nil {
			return nil, err
		}
		info, err := os.Lstat(path)
		if err != nil {
			return nil, err
		}
		st, ok := info.Sys().(*syscall.Stat_t)
		if !ok || info.Mode()&os.ModeSocket == 0 || info.Mode().Perm()&0077 != 0 || uint32(st.Uid) != uid {
			return nil, ErrDenied
		}
		if ops.beforeDial != nil {
			ops.beforeDial()
		}
		a.mu.Lock()
		if a.stop {
			a.mu.Unlock()
			return nil, ErrDenied
		}
		a.dialSelected = true
		a.mu.Unlock()
		conn, err := ops.dial(ctx, path)
		if conn == nil {
			// net.Dialer can create and internally close an fd on a failed
			// connect without returning that close result to this caller.
			a.mu.Lock()
			a.dialUnknown = true
			a.mu.Unlock()
		}
		if conn != nil {
			a.mu.Lock()
			a.raw = conn
			a.mu.Unlock()
			owner, ownErr := ops.own(conn)
			a.mu.Lock()
			a.owner = owner
			unixConn, _ := conn.(*net.UnixConn)
			a.unix = unixConn
			a.mu.Unlock()
			if ownErr != nil {
				return nil, errors.Join(err, ownErr)
			}
		}
		if err != nil {
			return nil, err
		}
		a.mu.Lock()
		owner, unixConn := a.owner, a.unix
		stopped = a.stop
		a.mu.Unlock()
		if owner == nil || unixConn == nil || stopped {
			return nil, ErrDenied
		}
		if err := ops.peer(owner, uid); err != nil {
			return nil, err
		}
		return unixConn, nil
	}()
	returned = true
	return result, err
}

func (a *authorityPrivateDialAttempt) close() error {
	if a == nil {
		return nil
	}
	a.mu.Lock()
	a.stop = true
	returned, raw, owner, dialUnknown := a.returned, a.raw, a.owner, a.dialUnknown
	a.mu.Unlock()
	if !returned {
		return native.ErrTransportClosePending
	}
	if dialUnknown {
		return native.ErrTransportCloseUnknown
	}
	if owner == nil {
		if raw != nil {
			return native.ErrTransportCloseUnknown
		}
		a.releaseIfConfirmed()
		return nil
	}
	err := owner.Close()
	if err == nil {
		a.releaseIfConfirmed()
	}
	return err
}

// requestClose never waits on a peer callback. The same owner is selected at
// most once, while the ingress retains this attempt until its witness settles.
func (a *authorityPrivateDialAttempt) requestClose() {
	if a != nil {
		a.mu.Lock()
		a.stop = true
		a.mu.Unlock()
		a.requestOnce.Do(func() { go func() { _ = a.close() }() })
	}
}

func (a *authorityPrivateDialAttempt) joinClose() error {
	if a == nil {
		return nil
	}
	<-a.openDone
	a.mu.Lock()
	returned, owner, openErr := a.returned, a.owner, a.openErr
	a.mu.Unlock()
	if !returned {
		return errors.Join(openErr, native.ErrTransportCloseUnknown)
	}
	err := a.close()
	if errors.Is(err, native.ErrTransportClosePending) && owner != nil {
		done := owner.CloseDone()
		if done == nil {
			return native.ErrTransportCloseUnknown
		}
		<-done
		err = a.close()
	}
	if err != nil {
		return errors.Join(openErr, err)
	}
	return nil
}

func privateParent(path string, uid uint32) error {
	if !filepath.IsAbs(path) || filepath.Clean(path) != path {
		return ErrDenied
	}
	info, err := os.Lstat(filepath.Dir(path))
	if err != nil {
		return err
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 || info.Mode().Perm()&0077 != 0 || uint32(st.Uid) != uid {
		return ErrDenied
	}
	return nil
}

// ListenPrivate creates an edge-dedicated socket in an existing private
// directory. It never deletes a pre-existing socket or changes another owner's
// permissions. UID is an OS service principal, not a header or request field.
func ListenPrivate(path string, callerUID uint32) (net.Listener, error) {
	return listenPrivate(path, callerUID, false)
}

// ListenPrivateWithCloseWitness retains the original listener and the result
// of its first physical Close. Every caller must retain this returned object;
// an unknown first close is never retried or treated as confirmed.
func ListenPrivateWithCloseWitness(path string, callerUID uint32) (net.Listener, error) {
	return listenPrivate(path, callerUID, true)
}

func listenPrivate(path string, callerUID uint32, witnessed bool) (net.Listener, error) {
	if err := privateParent(path, uint32(os.Geteuid())); err != nil {
		return nil, err
	}
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		return nil, err
	}
	// Do not unlink after shutdown: preserve the original endpoint identity for
	// the service operator to reconcile, rather than deleting a replacement.
	l.SetUnlinkOnClose(false)
	private := &privateListener{Listener: l, uid: callerUID}
	if witnessed {
		private.closeState = &privateListenerCloseState{}
	}
	return finishPrivateListenerSetup(private, path, witnessed, os.Chmod)
}

func finishPrivateListenerSetup(private *privateListener, path string, witnessed bool, chmod func(string, os.FileMode) error) (net.Listener, error) {
	if err := chmod(path, 0600); err != nil {
		closeErr := private.Close()
		if !witnessed {
			return nil, err
		}
		if witnessed && closeErr != nil {
			return private, errors.Join(err, closeErr)
		}
		return nil, errors.Join(err, closeErr)
	}
	return private, nil
}

type privateListener struct {
	net.Listener
	uid        uint32
	closeState *privateListenerCloseState
}

type privateListenerCloseState struct {
	mu                sync.Mutex
	started, returned bool
	err               error
}

// A failed first physical close must keep its original object alive even if
// every product and server reference is later dropped.
var originalPrivateListenerCustody = struct {
	sync.Mutex
	live map[*privateListener]struct{}
}{live: make(map[*privateListener]struct{})}

func (l *privateListener) Close() error {
	if l.closeState == nil {
		return l.Listener.Close()
	}
	s := l.closeState
	s.mu.Lock()
	if s.started {
		if !s.returned {
			s.mu.Unlock()
			return ErrLocalCallerDraining
		}
		err := s.err
		s.mu.Unlock()
		return err
	}
	s.started = true
	originalPrivateListenerCustody.Lock()
	originalPrivateListenerCustody.live[l] = struct{}{}
	originalPrivateListenerCustody.Unlock()
	s.mu.Unlock()

	err := closeOriginalPrivateListener(l.Listener)
	if err != nil {
		err = errors.Join(ErrOriginalPrivateListenerCloseUnknown, err)
	}
	s.mu.Lock()
	s.returned, s.err = true, err
	s.mu.Unlock()
	if err == nil {
		originalPrivateListenerCustody.Lock()
		delete(originalPrivateListenerCustody.live, l)
		originalPrivateListenerCustody.Unlock()
	}
	return err
}

func closeOriginalPrivateListener(l net.Listener) (err error) {
	returned := false
	defer func() {
		if !returned {
			_ = recover()
			err = ErrOriginalPrivateListenerCloseUnknown
		}
	}()
	err = l.Close()
	returned = true
	return err
}

// InspectOriginalPrivateListener reports the same listener's first close. It
// cannot witness accepted connection drain, product authority, or admission.
func InspectOriginalPrivateListener(listener net.Listener) (OriginalPrivateListenerStatus, error) {
	l, ok := listener.(*privateListener)
	if !ok || l == nil || l.closeState == nil {
		return OriginalPrivateListenerStatus{}, ErrDenied
	}
	s := l.closeState
	s.mu.Lock()
	defer s.mu.Unlock()
	return OriginalPrivateListenerStatus{CloseStarted: s.started, CloseReturned: s.returned,
		CloseConfirmed: s.returned && s.err == nil, FirstError: s.err}, nil
}

// A witnessed listener selected for closure, including an UNKNOWN partial,
// is never accepted as a fresh service listener.
func (l *privateListener) permitsServe() bool {
	if l.closeState == nil {
		return true
	}
	l.closeState.mu.Lock()
	defer l.closeState.mu.Unlock()
	return !l.closeState.started
}

func (l *privateListener) Accept() (net.Conn, error) {
	for {
		c, err := l.Listener.Accept()
		if err != nil {
			return nil, err
		}
		if err = checkPeerUID(c, l.uid); err == nil {
			return c, nil
		}
		_ = c.Close()
	}
}

func DialPrivate(ctx context.Context, path string, peerUID uint32) (net.Conn, error) {
	if err := privateParent(path, peerUID); err != nil {
		return nil, err
	}
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok || info.Mode()&os.ModeSocket == 0 || info.Mode().Perm()&0077 != 0 || uint32(st.Uid) != peerUID {
		return nil, ErrDenied
	}
	c, err := (&net.Dialer{Timeout: 5 * time.Second}).DialContext(ctx, "unix", path)
	if err != nil {
		return nil, err
	}
	if err = checkPeerUID(c, peerUID); err != nil {
		_ = c.Close()
		return nil, err
	}
	return c, nil
}

// NewIPCBackend is a fixed local destination for ingress. The private socket
// belongs to one service edge; it is not a generic proxy or a fast-path channel.
func NewIPCBackend(path string, peerUID uint32) (*http.Transport, error) {
	if err := privateParent(path, peerUID); err != nil {
		return nil, err
	}
	return &http.Transport{Proxy: nil, DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
		return DialPrivate(ctx, path, peerUID)
	}, MaxConnsPerHost: 16, MaxIdleConnsPerHost: 16, IdleConnTimeout: time.Minute, ResponseHeaderTimeout: 30 * time.Second, DisableCompression: true, DisableKeepAlives: true, MaxResponseHeaderBytes: 64 << 10}, nil
}
