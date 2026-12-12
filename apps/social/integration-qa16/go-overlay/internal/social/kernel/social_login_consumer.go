package kernel

import (
	"context"
	"crypto/subtle"
	"sync"
	"time"
)

// SocialLoginConsumer is the service-lifetime dispatcher for one exclusively
// held store. The normal service must create it once, not per HTTP request.
// It exports no recovery inventory, family credentials or account authority.
type SocialLoginConsumer struct {
	mu                   sync.Mutex
	store                *SocialLoginTransactions
	transport            *SocialLoginFamilyTransport
	owners               map[string]*SocialLoginAttemptOwner
	closing              bool
	active               int
	drained              chan struct{}
	shutdown             context.Context
	stop                 context.CancelFunc
	qaFlight             sync.Mutex
	profileFailureNotice sync.Once
}

const socialLoginOperationTimeout = 15 * time.Second

func NewSocialLoginConsumer(store *SocialLoginTransactions, transport *SocialLoginFamilyTransport) (*SocialLoginConsumer, error) {
	if store == nil || transport == nil || transport.signer == nil {
		return nil, ErrSocialLoginUnavailable
	}
	if store.profile == socialLoginM1QA {
		bound, ok := transport.signer.(*SocialLoginProtectedBackendSigner)
		if !ok || bound.profile != socialLoginM1QA || bound.m1qa == nil || store.m1qa != bound.m1qa {
			return nil, ErrSocialLoginBinding
		}
	}

	shutdown, stop := context.WithCancel(context.Background())
	drained := make(chan struct{})
	close(drained)
	return &SocialLoginConsumer{store: store, transport: transport, owners: make(map[string]*SocialLoginAttemptOwner), drained: drained, shutdown: shutdown, stop: stop}, nil
}

func (*SocialLoginConsumer) String() string     { return "[Social login consumer: server-only]" }
func (c *SocialLoginConsumer) GoString() string { return c.String() }

func (c *SocialLoginConsumer) operationBase(ctx context.Context) (context.Context, func(), error) {
	if c == nil || ctx == nil {
		return nil, nil, ErrSocialLoginUnavailable
	}
	if err := ctx.Err(); err != nil {
		return nil, nil, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closing {
		return nil, nil, ErrSocialLoginClosed
	}
	if c.active == 0 {
		c.drained = make(chan struct{})
	}
	c.active++
	bounded, cancel := context.WithTimeout(ctx, socialLoginOperationTimeout)
	stopHook := context.AfterFunc(c.shutdown, cancel)
	var once sync.Once
	return bounded, func() {
		once.Do(func() {
			stopHook()
			cancel()
			c.mu.Lock()
			defer c.mu.Unlock()
			c.active--
			if c.active == 0 {
				close(c.drained)
			}
		})
	}, nil
}

// Cached owners retain the originally authenticated binding and cancellation
// outcome. New owners authenticate custody outside the admission mutex, then
// recheck closure and publish uniquely. No store work runs under c.mu.
func (c *SocialLoginConsumer) owner(ctx context.Context, id, binding string) (*SocialLoginAttemptOwner, error) {
	if !socialLoginToken(id) || !socialLoginToken(binding) {
		return nil, ErrSocialLoginBinding
	}
	c.mu.Lock()
	if c.closing {
		c.mu.Unlock()
		return nil, ErrSocialLoginClosed
	}
	if owner := c.owners[id]; owner != nil {
		c.mu.Unlock()
		if subtle.ConstantTimeCompare([]byte(owner.binding), []byte(binding)) != 1 {
			return nil, ErrSocialLoginBinding
		}
		return owner, nil
	}
	c.mu.Unlock()
	owner, err := NewSocialLoginAttemptOwner(ctx, c.store, c.transport, id, binding)
	if err != nil {
		return nil, err
	}
	// Bind before publication and before any original account acquisition. This
	// is the actual service-owned login transaction, not a detached HTTP ctx.
	if err = owner.bindOriginalAccountLifecycle(c.shutdown); err != nil {
		return nil, err
	}
	keepOwner := false
	defer func() {
		if !keepOwner {
			owner.accountStop()
		}
	}()
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closing {
		return nil, ErrSocialLoginClosed
	}
	if existing := c.owners[id]; existing != nil {
		if subtle.ConstantTimeCompare([]byte(existing.binding), []byte(binding)) != 1 {
			return nil, ErrSocialLoginBinding
		}
		return existing, nil
	}
	if len(c.owners) >= socialLoginMaxTransactions {
		return nil, ErrSocialLoginUnavailable
	}
	c.owners[id] = owner
	keepOwner = true
	return owner, nil
}

func (c *SocialLoginConsumer) Begin(ctx context.Context, intent SocialLoginIntent) (output SocialLoginStart, outputErr error) {
	return c.beginOriginal(ctx, intent, "", false)
}

// privateStartKey is Native-generated correlation, not an actor or grant. It
// must never be logged, returned as public data, or attached to an old attempt.
func (c *SocialLoginConsumer) BeginOriginal(ctx context.Context, intent SocialLoginIntent, privateStartKey string) (SocialLoginStart, error) {
	if !socialLoginToken(privateStartKey) {
		return SocialLoginStart{}, ErrSocialLoginInvalid
	}
	return c.beginOriginal(ctx, intent, privateStartKey, true)
}

func (c *SocialLoginConsumer) beginOriginal(ctx context.Context, intent SocialLoginIntent, privateStartKey string, keyed bool) (output SocialLoginStart, outputErr error) {
	ctx, done, err := c.operation(ctx)
	if err != nil {
		return SocialLoginStart{}, err
	}
	defer done()
	defer c.finishOriginalStart(ctx, &output, &outputErr)
	var start SocialLoginStart
	if keyed {
		start, err = c.store.BeginOriginal(ctx, intent, privateStartKey)
	} else {
		start, err = c.store.Begin(ctx, intent)
	}
	if err != nil {
		return start, err
	}
	if _, err := c.owner(ctx, start.TransactionID(), start.CookieBinding()); err != nil {
		start.authorize = ""
		return start, err
	}
	return start, nil
}

// Read only: notably does NOT call owner(), Begin(), a signer, redeem or any
// first-device effect. Later ordinary flow may adopt the recovered same cookie.
func (c *SocialLoginConsumer) ObserveOriginalStart(ctx context.Context, privateStartKey string) (output SocialLoginStart, outputErr error) {
	ctx, done, err := c.operation(ctx)
	if err != nil {
		return SocialLoginStart{}, err
	}
	defer done()
	defer c.finishOriginalStart(ctx, &output, &outputErr)
	original, err := c.store.ObserveOriginalStart(ctx, privateStartKey)
	if err != nil {
		return original, err
	}
	// Respect an already-retained owner's cancellation/flight first cause even
	// if its failed persistence left the sealed record apparently active. This
	// only reads an existing owner; it must not create one through owner().
	c.mu.Lock()
	existing, closing := c.owners[original.TransactionID()], c.closing
	c.mu.Unlock()
	if closing {
		original.authorize = ""
		return original, ErrSocialLoginClosed
	}
	if existing != nil {
		if subtle.ConstantTimeCompare([]byte(existing.binding), []byte(original.CookieBinding())) != 1 {
			original.authorize = ""
			return original, ErrSocialLoginBinding
		}
		return existing.ResumeStart(ctx)
	}
	return original, nil
}
func (c *SocialLoginConsumer) ResumeStart(ctx context.Context, id, binding string) (output SocialLoginStart, outputErr error) {
	ctx, done, err := c.operation(ctx)
	if err != nil {
		return SocialLoginStart{}, err
	}
	defer done()
	defer c.finishOriginalStart(ctx, &output, &outputErr)
	owner, err := c.owner(ctx, id, binding)
	if err != nil {
		return SocialLoginStart{}, err
	}
	return owner.ResumeStart(ctx)
}
func (c *SocialLoginConsumer) View(ctx context.Context, id, binding string) (SocialLoginView, error) {
	ctx, done, err := c.operationBase(ctx)
	if err != nil {
		return SocialLoginView{}, err
	}
	defer done()
	return c.store.View(ctx, id, binding)
}
func (c *SocialLoginConsumer) BindCallback(ctx context.Context, id, binding, callbackURL string) (output SocialLoginView, outputErr error) {
	ctx, done, err := c.operation(ctx)
	if err != nil {
		return SocialLoginView{}, err
	}
	defer done()
	defer func() {
		if current := c.m1qaCurrent(ctx); current != nil {
			output = SocialLoginView{}
			outputErr = joinM1QAOutcome(outputErr, current)
		}
	}()
	owner, err := c.owner(ctx, id, binding)
	if err != nil {
		return SocialLoginView{}, err
	}
	return owner.BindCallback(ctx, callbackURL)
}
func (c *SocialLoginConsumer) RedeemAndCapture(ctx context.Context, id, binding string) (output SocialLoginView, outputErr error) {
	ctx, done, err := c.operation(ctx)
	if err != nil {
		return SocialLoginView{}, err
	}
	defer done()
	defer func() {
		if current := c.m1qaCurrent(ctx); current != nil {
			output = SocialLoginView{}
			outputErr = joinM1QAOutcome(outputErr, current)
		}
	}()
	owner, err := c.owner(ctx, id, binding)
	if err != nil {
		return SocialLoginView{}, err
	}
	return owner.RedeemAndCapture(ctx)
}
func (c *SocialLoginConsumer) Cancel(ctx context.Context, id, binding string) error {
	ctx, done, err := c.operationBase(ctx)
	if err != nil {
		return err
	}
	defer done()
	owner, err := c.owner(ctx, id, binding)
	if err != nil {
		return err
	}
	return owner.Cancel(ctx)
}

// Begin creates a genuinely new local transaction only when explicitly called.
// A caller with existing cookies must use ResumeStart, not replace the attempt.
// On error any returned custody is retained, but never a sendable authorize URL.

// CloseAdmission cancels requests and waits for their callers to drain. It does
// NOT mutate durable transactions or close the store: the normal service may
// close storage/idle connections only AFTER this returns nil. On timeout all
// owners/resources remain held; repeat this wait, never replace the consumer.
// A protected signer must cooperate with context cancellation; this API cannot
// forcibly interrupt arbitrary signer code. Restart uses original sealed state.
func (c *SocialLoginConsumer) CloseAdmission(ctx context.Context) error {
	if c == nil || ctx == nil {
		return ErrSocialLoginUnavailable
	}
	c.mu.Lock()
	c.closing = true
	c.stop()
	drained := c.drained
	c.mu.Unlock()
	select {
	case <-drained:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// Post-current refusal revokes navigation, never the original local custody.
// This is also used after uncertain append: do not regenerate IDs or a URL.
func (c *SocialLoginConsumer) finishOriginalStart(ctx context.Context, output *SocialLoginStart, outputErr *error) {
	if current := c.m1qaCurrent(ctx); current != nil {
		output.authorize = ""
		*outputErr = joinM1QAOutcome(*outputErr, current)
	}
}
