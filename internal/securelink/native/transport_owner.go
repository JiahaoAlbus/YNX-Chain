package native

import (
	"errors"
	"fmt"
	"net"
	"reflect"
	"sync"
	"syscall"
	"time"
)

var (
	ErrTransportClosePending = errors.New("securelink: original transport close pending")
	ErrTransportCloseUnknown = errors.New("securelink: original transport close unknown")
)

// TransportCloseStatus is a local observation, never authentication or a
// witness that a peer, business operation, or Source has closed.
type TransportCloseStatus struct {
	Started, Returned, Confirmed bool
	FirstError                   error
}

// OwnedTransport retains one actual socket. Value copies share the same close
// selection. It must be installed at accept/dial, before any caller can close
// the raw socket or start the native handshake.
type OwnedTransport struct{ state *ownedTransportState }

type ownedTransportState struct {
	mu                          sync.Mutex
	conn                        net.Conn
	raw                         syscall.RawConn
	initReturned                bool
	initErr                     error
	started, returned, finished bool
	first                       error
	done                        chan struct{}
}

// Failed or unfinished original closes remain reachable for process lifetime.
// No finalizer, retry, or replacement fd can turn UNKNOWN into completion.
var ownedTransportCustody = struct {
	sync.Mutex
	live map[*ownedTransportState]struct{}
}{live: make(map[*ownedTransportState]struct{})}

// OwnTransport adopts the original net.Conn before probing syscall access. A
// non-nil partial must be retained and closed once even when err is non-nil.
// It never dials or replaces the input; rewrapping preserves the same owner.
func OwnTransport(conn net.Conn) (owner *OwnedTransport, err error) {
	if conn == nil {
		return nil, ErrUnavailable
	}
	v := reflect.ValueOf(conn)
	if (v.Kind() == reflect.Pointer || v.Kind() == reflect.Interface) && v.IsNil() {
		return nil, ErrUnavailable
	}
	if owned, ok := conn.(*OwnedTransport); ok {
		if owned == nil || owned.state == nil {
			return nil, ErrUnavailable
		}
		owned.state.mu.Lock()
		initReturned, initErr := owned.state.initReturned, owned.state.initErr
		owned.state.mu.Unlock()
		if initErr != nil {
			return owned, initErr
		}
		if !initReturned {
			return owned, ErrTransportCloseUnknown
		}
		return owned, initErr
	}
	s := &ownedTransportState{conn: conn, done: make(chan struct{})}
	owner = &OwnedTransport{state: s}
	// The probe itself may fail or never return. Hold the original first; on
	// any partial it remains held until that same owner's close is confirmed.
	ownedTransportCustody.Lock()
	ownedTransportCustody.live[s] = struct{}{}
	ownedTransportCustody.Unlock()
	returned := false
	defer func() {
		if !returned {
			value := recover()
			err = ErrTransportCloseUnknown
			if original, ok := value.(error); ok {
				err = errors.Join(ErrTransportCloseUnknown, original)
			} else if value != nil {
				err = fmt.Errorf("%w: socket probe panic (%T)", ErrTransportCloseUnknown, value)
			}
		}
		s.mu.Lock()
		s.initReturned, s.initErr = returned, err
		if returned && err == nil && !s.started {
			ownedTransportCustody.Lock()
			delete(ownedTransportCustody.live, s)
			ownedTransportCustody.Unlock()
		}
		s.mu.Unlock()
	}()
	socket, ok := conn.(syscall.Conn)
	if !ok {
		returned = true
		return owner, errors.New("securelink: native TLS requires a pollable OS socket")
	}
	raw, err := socket.SyscallConn()
	if err != nil || raw == nil || (reflect.ValueOf(raw).Kind() == reflect.Pointer && reflect.ValueOf(raw).IsNil()) {
		returned = true
		if err != nil {
			return owner, err
		}
		return owner, ErrUnavailable
	}
	s.mu.Lock()
	s.raw = raw
	s.mu.Unlock()
	returned = true
	return owner, nil
}

func (t *OwnedTransport) CloseStatus() TransportCloseStatus {
	if t == nil || t.state == nil {
		return TransportCloseStatus{FirstError: ErrTransportCloseUnknown}
	}
	s := t.state
	s.mu.Lock()
	defer s.mu.Unlock()
	return TransportCloseStatus{Started: s.started, Returned: s.returned,
		Confirmed: s.returned && s.first == nil, FirstError: s.first}
}

// CloseDone is closed after the one selected original socket close has
// returned or exited abnormally and its observation has been recorded. It is
// not evidence that native TLS state, a peer, or a product lease has retired.
// A nil channel means no original owner is available to observe.
func (t *OwnedTransport) CloseDone() <-chan struct{} {
	if t == nil || t.state == nil {
		return nil
	}
	return t.state.done
}

func (t *OwnedTransport) closing() bool {
	if t == nil || t.state == nil {
		return true
	}
	t.state.mu.Lock()
	defer t.state.mu.Unlock()
	return t.state.started
}

func (t *OwnedTransport) Close() (err error) {
	if t == nil || t.state == nil {
		return ErrTransportCloseUnknown
	}
	s := t.state
	s.mu.Lock()
	if s.started {
		if s.finished {
			err := s.first
			s.mu.Unlock()
			return err
		}
		s.mu.Unlock()
		return ErrTransportClosePending
	}
	s.started = true
	ownedTransportCustody.Lock()
	ownedTransportCustody.live[s] = struct{}{}
	ownedTransportCustody.Unlock()
	s.mu.Unlock()
	returned := false
	defer func() {
		if !returned {
			value := recover()
			cause := ErrTransportCloseUnknown
			if original, ok := value.(error); ok {
				cause = errors.Join(ErrTransportCloseUnknown, original)
			} else if value != nil {
				cause = fmt.Errorf("%w: close panic (%T)", ErrTransportCloseUnknown, value)
			}
			s.mu.Lock()
			s.first, s.finished = cause, true
			close(s.done)
			s.mu.Unlock()
			err = cause
		}
	}()
	err = s.conn.Close()
	returned = true
	if err != nil {
		err = errors.Join(ErrTransportCloseUnknown, err)
	}
	s.mu.Lock()
	s.returned, s.finished, s.first = true, true, err
	close(s.done)
	s.mu.Unlock()
	if err == nil {
		ownedTransportCustody.Lock()
		delete(ownedTransportCustody.live, s)
		ownedTransportCustody.Unlock()
	}
	return err
}

func (t *OwnedTransport) SyscallConn() (syscall.RawConn, error) {
	if t == nil || t.state == nil {
		return nil, ErrUnavailable
	}
	t.state.mu.Lock()
	defer t.state.mu.Unlock()
	if t.state.started {
		return nil, net.ErrClosed
	}
	if t.state.initErr != nil {
		return nil, t.state.initErr
	}
	if !t.state.initReturned {
		return nil, ErrTransportCloseUnknown
	}
	return t.state.raw, nil
}
func (t *OwnedTransport) Read(p []byte) (int, error) {
	if t.closing() {
		return 0, net.ErrClosed
	}
	return t.state.conn.Read(p)
}
func (t *OwnedTransport) Write(p []byte) (int, error) {
	if t.closing() {
		return 0, net.ErrClosed
	}
	return t.state.conn.Write(p)
}
func (t *OwnedTransport) LocalAddr() net.Addr  { return t.state.conn.LocalAddr() }
func (t *OwnedTransport) RemoteAddr() net.Addr { return t.state.conn.RemoteAddr() }
func (t *OwnedTransport) SetDeadline(v time.Time) error {
	return t.state.conn.SetDeadline(v)
}
func (t *OwnedTransport) SetReadDeadline(v time.Time) error {
	return t.state.conn.SetReadDeadline(v)
}
func (t *OwnedTransport) SetWriteDeadline(v time.Time) error {
	return t.state.conn.SetWriteDeadline(v)
}
