//go:build !unix

package contribution

import (
	"context"
	"time"
)

// This profile has no trusted local process CPU clock. Low CPU admission fails
// explicitly;1000 preserves the original unrestricted cooperative behavior.
type ioDuty struct {
	cpu    uint64
	start  time.Time
	active time.Duration
}

func newIODuty(cpu uint64) (*ioDuty, error) {
	if cpu != 1000 {
		return nil, ErrUnsupported
	}
	return &ioDuty{cpu: cpu, start: time.Now()}, nil
}
func (d *ioDuty) run(ctx context.Context, phase func() error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	err := phase()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return err
}
func (d *ioDuty) record(ctx context.Context, phase func() error) error { return d.run(ctx, phase) }
func (d *ioDuty) wait(ctx context.Context, used time.Duration) error   { return ctx.Err() }
func (d *ioDuty) bind(ctx context.Context, input []byte) (Binding, error) {
	var out Binding
	err := d.run(ctx, func() error { out = Bind(input); return nil })
	return out, err
}
