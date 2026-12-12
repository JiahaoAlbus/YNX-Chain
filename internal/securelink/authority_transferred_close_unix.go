//go:build linux || darwin

package securelink

import (
	"errors"
	"io"
	"net"
	"os"
	"reflect"
	"sync"
	"time"
)

var errAuthorityTransferredClosePending = errors.New("secure link: original transferred close pending")

type authorityTransferredCloseStatus struct {
	Started, Returned, Confirmed bool
	FirstError                   error
}

// One instance owns exactly one object transferred from the original control
// pair. Error, panic, Goexit and a callback that never returns remain strongly
// held; no later call selects a second physical close.
type authorityTransferredClose struct {
	mu                          sync.Mutex
	original                    io.Closer
	closeFn                     func() error
	started, returned, finished bool
	first                       error
	panicValue                  any
	done                        chan struct{}
}

func (o *authorityTransferredClose) closeDone() <-chan struct{} {
	if o == nil {
		return nil
	}
	return o.done
}

var authorityTransferredCloseCustody = struct {
	sync.Mutex
	live map[*authorityTransferredClose]struct{}
}{live: make(map[*authorityTransferredClose]struct{})}

func prepareAuthorityTransferredClose(original io.Closer, closeFn func() error) (*authorityTransferredClose, error) {
	if original == nil {
		return nil, ErrDenied
	}
	v := reflect.ValueOf(original)
	switch v.Kind() {
	case reflect.Chan, reflect.Func, reflect.Interface, reflect.Map, reflect.Pointer, reflect.Slice:
		if v.IsNil() {
			return nil, ErrDenied
		}
	}
	return &authorityTransferredClose{original: original, closeFn: closeFn, done: make(chan struct{})}, nil
}

func newAuthorityTransferredClose(original io.Closer) (*authorityTransferredClose, error) {
	o, err := prepareAuthorityTransferredClose(original, nil)
	if err != nil {
		return nil, err
	}
	authorityTransferredCloseCustody.Lock()
	authorityTransferredCloseCustody.live[o] = struct{}{}
	authorityTransferredCloseCustody.Unlock()
	return o, nil
}

func (o *authorityTransferredClose) status() authorityTransferredCloseStatus {
	if o == nil {
		return authorityTransferredCloseStatus{FirstError: errAuthorityControlPairUnknown}
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	return authorityTransferredCloseStatus{Started: o.started, Returned: o.returned, Confirmed: o.returned && o.first == nil, FirstError: o.first}
}

func (o *authorityTransferredClose) close() (err error) {
	if o == nil {
		return errAuthorityControlPairUnknown
	}
	o.mu.Lock()
	if o.started {
		if !o.finished {
			o.mu.Unlock()
			return errAuthorityTransferredClosePending
		}
		err := o.first
		o.mu.Unlock()
		return err
	}
	o.started = true
	o.mu.Unlock()
	returned := false
	defer func() {
		if !returned {
			value := recover()
			err = errAuthorityControlPairUnknown
			if cause, ok := value.(error); ok {
				err = errors.Join(err, cause)
			}
			o.mu.Lock()
			o.panicValue = value
			o.first = err
			o.finished = true
			close(o.done)
			o.mu.Unlock()
		}
	}()
	if o.closeFn != nil {
		err = o.closeFn()
	} else {
		err = o.original.Close()
	}
	returned = true
	if err != nil {
		err = errors.Join(errAuthorityControlPairUnknown, err)
	}
	o.mu.Lock()
	o.returned = true
	o.finished = true
	o.first = err
	close(o.done)
	o.mu.Unlock()
	if err == nil {
		authorityTransferredCloseCustody.Lock()
		delete(authorityTransferredCloseCustody.live, o)
		authorityTransferredCloseCustody.Unlock()
	}
	return err
}

// These wrappers never expose an independently closable original as part of
// the pair return. Copies must not be made; all callers retain the pointer.
type authorityTransferredControl struct {
	original *net.UnixConn
	owner    *authorityTransferredClose
}

func (c *authorityTransferredControl) Read(p []byte) (int, error)  { return c.original.Read(p) }
func (c *authorityTransferredControl) Write(p []byte) (int, error) { return c.original.Write(p) }
func (c *authorityTransferredControl) SetDeadline(v time.Time) error {
	return c.original.SetDeadline(v)
}
func (c *authorityTransferredControl) SetWriteDeadline(v time.Time) error {
	return c.original.SetWriteDeadline(v)
}
func (c *authorityTransferredControl) Close() error { return c.owner.close() }

type authorityTransferredNode struct {
	original *os.File
	owner    *authorityTransferredClose
}

func (n *authorityTransferredNode) Fd() uintptr                 { return n.original.Fd() }
func (n *authorityTransferredNode) Write(p []byte) (int, error) { return n.original.Write(p) }
func (n *authorityTransferredNode) Close() error                { return n.owner.close() }
