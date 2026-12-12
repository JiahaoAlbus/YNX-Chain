package resourceauthority

import (
	"context"
	"errors"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/contribution"
	auth "github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/authresourcesource"
)

var ErrSourceTransferred = errors.New("original resource Source custody transferred to Runner")
var ErrSourceBusy = errors.New("original resource Source observation in flight")

// TransferOriginalToRunner transfers the exact held Source to the original
// Runner constructor, once. It creates neither consent nor a dispatch path.
// If no Runner is returned this Owner retains that same Source. The caller
// owns every nonnil returned Runner, even with an error, and must drain/close it; Owner must never close the
// transferred Source. Normal helper assembly remains independently gated.
func (o *Owner) TransferOriginalToRunner(ctx context.Context, path string, executor *contribution.PinnedWASMExecutor) (*contribution.Runner, error) {
	return o.transferAndRetire(ctx, func(s source) (*contribution.Runner, error) {
		original, ok := s.(*auth.Source)
		if !ok || original == nil {
			return nil, auth.ErrNotSupplied
		}
		return contribution.NewOriginalSourceRunner(ctx, path, original, executor)
	})
}

func (o *Owner) transferAndRetire(ctx context.Context, construct func(source) (*contribution.Runner, error)) (*contribution.Runner, error) {
	runner, err := o.transferOriginal(ctx, construct)
	var current *contribution.OriginalSourceCurrentError
	if runner == nil && errors.As(err, &current) && !current.CallerCanceled && current.Cause != nil {
		// The original failure has already been published under the owner lock.
		// Preserve and drain the same owner, including a partial/failed close.
		_, _ = o.Close(ctx)
	}
	return runner, err
}

// Private test port: production above always supplies the concrete original
// constructor. The owner lock covers selection, construction and custody
// publication so concurrent Close, review and another transfer cannot race.
func (o *Owner) transferOriginal(ctx context.Context, construct func(source) (*contribution.Runner, error)) (*contribution.Runner, error) {
	if o == nil {
		return nil, auth.ErrNotSupplied
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.transferred {
		return nil, ErrSourceTransferred
	}
	if o.observations != 0 {
		return nil, ErrSourceBusy
	}
	if o.retired || o.closed || !o.status.Current || o.source == nil || o.reviewSelected || o.reviewPreparing || o.review != nil {
		return nil, auth.ErrRetired
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	runner, err := construct(o.source)
	if runner == nil {
		var current *contribution.OriginalSourceCurrentError
		if errors.As(err, &current) && !current.CallerCanceled && current.Cause != nil {
			if o.first == nil {
				o.first = current.Cause
				o.status.FirstCauseCode = causeCode(current.Cause)
			}
			o.status.Current = false
			o.status.Code = "NOT_ADMITTED"
			o.status.CleanupPending = true
		}
		if err != nil {
			return nil, err
		}
		return nil, auth.ErrNotSupplied
	}
	o.source = nil
	o.transferred = true
	o.retired = true
	o.status.Current = false
	o.status.Code = "NOT_ADMITTED"
	o.status.CleanupPending = false
	o.status.PhysicalComplete = false // physical completion belongs to Runner
	return runner, err
}
