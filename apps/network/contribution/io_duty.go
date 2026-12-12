//go:build unix

package contribution

import (
	"context"
	"crypto/sha512"
	"encoding/hex"
	"errors"
	"strconv"
	"syscall"
	"time"

	"golang.org/x/crypto/sha3"
)

// ioDuty is private scheduling DATA, never an authority or CPU service proof.
// Every Put/Serve constructs a fresh budget from that exact Work.cpuMilli.
// Explicit parameters share it across leaf phases; caller contexts cannot
// install, replace or reset one. CPU is process rusage measured around actual
// processing/IO phases. Other goroutines can conservatively add CPU; blocked IO
// and our own waits do not manufacture CPU. This is cooperative, not hard OS
// isolation. A maximum32KiB hash/IO phase runs before its debt is settled.
type ioDuty struct {
	cpu    uint64
	start  time.Time
	active time.Duration
}

func ioCPUTime() (time.Duration, error) {
	var usage syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &usage); err != nil {
		return 0, err
	}
	value := usage.Utime.Nano() + usage.Stime.Nano()
	if value < 0 {
		return 0, ErrUnsupported
	}
	return time.Duration(value), nil
}
func newIODuty(cpu uint64) (*ioDuty, error) {
	if cpu < 1 || cpu > 1000 {
		return nil, ErrLimit
	}
	if cpu < 1000 {
		if _, err := ioCPUTime(); err != nil {
			return nil, errors.Join(ErrUnsupported, err)
		}
	}
	return &ioDuty{cpu: cpu, start: time.Now()}, nil
}
func (d *ioDuty) wait(ctx context.Context, used time.Duration) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if d == nil || d.cpu == 1000 {
		return nil
	}
	if used < 0 || used > time.Duration(1<<63-1)-d.active {
		return ErrLimit
	}
	d.active += used
	if d.active > time.Duration(1<<63-1)/1000 {
		return ErrLimit
	}
	target := d.active * 1000 / time.Duration(d.cpu)
	if delay := target - time.Since(d.start); delay > 0 {
		timer := time.NewTimer(delay)
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-timer.C:
		}
	}
	return ctx.Err()
}

// record is used only for bounded phases in an existing critical section;
// their accumulated debt is settled after unlocking, never while blocking Stop.
func (d *ioDuty) record(ctx context.Context, phase func() error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if d == nil || d.cpu == 1000 {
		err := phase()
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return err
	}
	before, err := ioCPUTime()
	if err != nil {
		return errors.Join(ErrUnsupported, err)
	}
	phaseErr := phase()
	after, err := ioCPUTime()
	if err != nil {
		return errors.Join(ErrUnsupported, phaseErr, err)
	}
	used := after - before
	if used < 0 || used > time.Duration(1<<63-1)-d.active {
		return errors.Join(phaseErr, ErrLimit)
	}
	d.active += used
	return phaseErr
}
func (d *ioDuty) run(ctx context.Context, phase func() error) error {
	err := d.record(ctx, phase)
	return errors.Join(err, d.wait(ctx, 0))
}
func (d *ioDuty) bind(ctx context.Context, input []byte) (Binding, error) {
	a, b := sha3.New512(), sha512.New()
	for offset := 0; offset < len(input); {
		end := offset + objectReadBuffer
		if end > len(input) {
			end = len(input)
		}
		if err := d.run(ctx, func() error { a.Write(input[offset:end]); b.Write(input[offset:end]); return nil }); err != nil {
			return Binding{}, err
		}
		offset = end
	}
	var out Binding
	err := d.run(ctx, func() error {
		out = Binding{strconv.Itoa(len(input)), hex.EncodeToString(a.Sum(nil)), hex.EncodeToString(b.Sum(nil))}
		return nil
	})
	return out, err
}
