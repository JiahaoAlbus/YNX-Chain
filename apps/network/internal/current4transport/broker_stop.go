//go:build darwin || linux

package current4transport

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"os"
	"os/exec"
	"sync"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
)

type brokerStopControl struct {
	mu                                sync.Mutex
	conn                              *net.UnixConn
	parentStamp, nativeStamp          socketStamp
	nativeFile                        *os.File
	inherited                         int
	nonce                             uint64
	requested, acked, unknown, closed bool
	first                             error
	failurePresent                    bool
	failureCode                       int32
	reason                            uint32
	once                              sync.Once
	done                              chan struct{}
}

func newBrokerStopControl(ctx context.Context, o *LaunchOwner, native *exec.Cmd) (*brokerStopControl, error) {
	if ctx == nil || native == nil {
		return nil, ErrState
	}
	fds, stamps, err := createSocketPair()
	if err != nil {
		return nil, err
	}
	c := &brokerStopControl{parentStamp: stamps[0], nativeStamp: stamps[1], nativeFile: os.NewFile(uintptr(fds[1]), "original Native fresh STOP"), done: make(chan struct{})}
	parent := os.NewFile(uintptr(fds[0]), "original Go fresh STOP")
	conn, err := net.FileConn(parent)
	if err != nil {
		_ = parent.Close()
		_ = c.nativeFile.Close()
		return nil, err
	}
	if err = parent.Close(); err != nil {
		_ = conn.Close()
		_ = c.nativeFile.Close()
		return nil, err
	}
	var ok bool
	c.conn, ok = conn.(*net.UnixConn)
	if !ok {
		_ = conn.Close()
		_ = c.nativeFile.Close()
		return nil, ErrCustody
	}
	c.inherited = len(native.ExtraFiles) + 3
	native.ExtraFiles = append(native.ExtraFiles, c.nativeFile)
	return c, nil
}
func (c *brokerStopControl) seal(o *LaunchOwner) error {
	if c == nil || c.conn == nil || c.nativeFile == nil {
		return ErrCustody
	}
	for side, ch := range o.children {
		found := 0
		for index, f := range ch.command.ExtraFiles {
			if f == nil {
				return ErrCommand
			}
			info, e := f.Stat()
			if e != nil {
				return e
			}
			if info.Mode()&os.ModeSocket == 0 {
				continue
			}
			stamp, e := rawSocketStamp(int(f.Fd()))
			if e != nil {
				return e
			}
			if stamp == c.parentStamp {
				return ErrCustody
			}
			if stamp == c.nativeStamp {
				if side != int(Client) || index != c.inherited-3 || f != c.nativeFile {
					return ErrCustody
				}
				found++
			}
		}
		if side == int(Client) && found != 1 {
			return ErrCustody
		}
	}
	return nil
}
func (c *brokerStopControl) record(err error) {
	if err == nil {
		return
	}
	c.mu.Lock()
	if c.first == nil {
		c.first = err
	}
	c.unknown = true
	c.mu.Unlock()
}
func (c *brokerStopControl) check(ctx context.Context, o *LaunchOwner) error {
	o.mu.Lock()
	ids := [3]localipc.ProcessIdentity{o.parent, o.children[Producer].identity, o.children[Client].identity}
	waited := o.children[Client].waitComplete
	o.mu.Unlock()
	if waited {
		return ErrBrokerUnknown
	}
	// Transport cleanup uses a local IO context only, never mints a Source ctx.
	for _, id := range ids {
		if err := localipc.CheckProcessIdentity(ctx, id); err != nil {
			return err
		}
	}
	raw, e := c.conn.SyscallConn()
	if e != nil {
		return e
	}
	var result error
	e = raw.Control(func(fd uintptr) {
		stamp, err := inspectSocket(int(fd))
		if err != nil || stamp != c.parentStamp {
			result = ErrCustody
			return
		}
		uid, pid, err := brokerKernelPeer(int(fd))
		if err != nil || uid != ids[0].UID || (pid != ids[0].PID && pid != ids[2].PID) {
			result = ErrIdentity
		}
	})
	return errors.Join(e, result)
}
func encodeBrokerStop(kind byte, body []byte) []byte {
	b := make([]byte, 16, 16+len(body))
	copy(b, "YNXSDRN1")
	binary.BigEndian.PutUint16(b[8:10], 1)
	b[10] = kind
	binary.BigEndian.PutUint32(b[12:16], uint32(len(body)))
	return append(b, body...)
}
func (c *brokerStopControl) request(o *LaunchOwner) {
	if c == nil {
		return
	}
	c.once.Do(func() {
		o.mu.Lock()
		started := o.children[Client].process != nil
		o.mu.Unlock()
		if !started {
			close(c.done)
			return
		} // no Native scope could have been admitted
		c.mu.Lock()
		c.requested = true
		c.mu.Unlock()
		go func() {
			defer close(c.done)
			ioCtx, ioCancel := context.WithTimeout(context.Background(), 5*time.Second) // local transport inspection only; never a Source window
			defer ioCancel()
			var nonce [8]byte
			if _, e := rand.Read(nonce[:]); e != nil {
				c.record(e)
				return
			}
			n := binary.BigEndian.Uint64(nonce[:])
			if n == 0 {
				n = 1
			}
			c.mu.Lock()
			c.nonce = n
			c.mu.Unlock()
			if e := c.check(ioCtx, o); e != nil {
				c.record(e)
				return
			}
			body := binary.BigEndian.AppendUint64(nil, o.generation)
			body = binary.BigEndian.AppendUint64(body, n)
			frame := encodeBrokerStop(1, body)
			// Fixed local IO budget, not a Source permission/deadline. A partial write
			// is never resent; original nonce/control remains the only cleanup attempt.
			_ = c.conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
			for len(frame) > 0 {
				written, e := c.conn.Write(frame)
				if written > 0 {
					frame = frame[written:]
				}
				if e != nil {
					c.record(e)
					return
				}
				if written == 0 {
					c.record(io.ErrShortWrite)
					return
				}
			}
			var header [16]byte
			if _, e := io.ReadFull(c.conn, header[:]); e != nil {
				c.record(e)
				return
			}
			if string(header[:8]) != "YNXSDRN1" || binary.BigEndian.Uint16(header[8:10]) != 1 || header[10] != 2 || header[11] != 0 || binary.BigEndian.Uint32(header[12:16]) != 40 {
				c.record(ErrBrokerUnknown)
				return
			}
			var ack [40]byte
			if _, e := io.ReadFull(c.conn, ack[:]); e != nil {
				c.record(e)
				return
			}
			if binary.BigEndian.Uint64(ack[:8]) != o.generation || binary.BigEndian.Uint64(ack[8:16]) != n || binary.BigEndian.Uint32(ack[16:20]) != 1 || binary.BigEndian.Uint32(ack[20:24]) != 0 || binary.BigEndian.Uint32(ack[24:28]) != 0 || binary.BigEndian.Uint32(ack[28:32]) > 1 || binary.BigEndian.Uint32(ack[36:40]) > 10 || (binary.BigEndian.Uint32(ack[28:32]) == 0 && binary.BigEndian.Uint32(ack[32:36]) != 0) {
				c.record(ErrBrokerUnknown)
				return
			}
			if e := c.check(ioCtx, o); e != nil {
				c.record(e)
				return
			}
			c.mu.Lock()
			c.acked = true
			c.unknown = false
			c.failurePresent = binary.BigEndian.Uint32(ack[28:32]) == 1
			c.failureCode = int32(binary.BigEndian.Uint32(ack[32:36]))
			c.reason = binary.BigEndian.Uint32(ack[36:40])
			c.mu.Unlock()
		}()
	})
}
func (c *brokerStopControl) snapshotLocked(o *LaunchOwner) BrokerDrain {
	if c == nil {
		return BrokerDrain{GracefulNativeDrained: true}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	d := BrokerDrain{GracefulNativeDrained: c.acked, LocalProcessReclaimed: o.children[Producer].waitComplete && o.children[Client].waitComplete, Unknown: c.unknown || c.requested && !c.acked, NativeWaitComplete: o.children[Client].waitComplete, StopRequested: c.requested, OriginalAuthFailurePresent: c.failurePresent, OriginalAuthFailureCode: c.failureCode, Reason: c.reason}
	if c.first != nil {
		d.FirstCause = c.first.Error()
	}
	return d
}
func (c *brokerStopControl) snapshot(o *LaunchOwner) BrokerDrain {
	o.mu.Lock()
	defer o.mu.Unlock()
	return c.snapshotLocked(o)
}
func (c *brokerStopControl) drain(ctx context.Context, o *LaunchOwner) (BrokerDrain, error) {
	if c == nil {
		return BrokerDrain{}, ErrBrokerUnknown
	}
	c.request(o)
	select {
	case <-c.done:
		d := c.snapshot(o)
		if d.GracefulNativeDrained {
			return d, nil
		}
		return d, errors.Join(ErrBrokerUnknown, c.firstError())
	default:
	}
	select {
	case <-c.done:
		d := c.snapshot(o)
		if d.GracefulNativeDrained {
			return d, nil
		}
		return d, errors.Join(ErrBrokerUnknown, c.firstError())
	case <-ctx.Done():
		c.record(ctx.Err())
		return c.snapshot(o), errors.Join(ErrBrokerUnknown, ctx.Err())
	}
}
func (c *brokerStopControl) firstError() error { c.mu.Lock(); defer c.mu.Unlock(); return c.first }
func (c *brokerStopControl) interrupt() {
	if c != nil && c.conn != nil {
		_ = c.conn.SetReadDeadline(time.Now())
		_ = c.conn.SetWriteDeadline(time.Now())
	}
}
func (c *brokerStopControl) close(ctx context.Context, o *LaunchOwner) error {
	if c == nil {
		return nil
	}
	o.mu.Lock()
	nativeDone := o.children[Client].process == nil || o.children[Client].waitComplete
	o.mu.Unlock()
	if !nativeDone {
		return ErrWaitPending
	}
	c.interrupt()
	c.request(o)
	select {
	case <-c.done:
	case <-ctx.Done():
		c.record(ctx.Err())
		return errors.Join(ErrWaitPending, ErrBrokerUnknown, ctx.Err())
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return nil
	}
	var err error
	if c.conn != nil {
		err = c.conn.Close()
	}
	if c.nativeFile != nil {
		err = errors.Join(err, closeSocket(int(c.nativeFile.Fd()), c.nativeStamp, c.nativeFile))
	}
	if err == nil {
		c.closed = true
	}
	return err
}
func (c *brokerStopControl) localComplete() bool {
	if c == nil {
		return true
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.closed
}
