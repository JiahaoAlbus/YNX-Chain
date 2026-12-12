package contribution

// This module is a controlled PUBLIC-object transport consumer. It does not
// open a listener, discover a peer or admit a production Source. A trusted host
// supplies the original request admission and its already authenticated writer.
import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"strconv"
	"sync"
	"time"
)

const (
	ServeChunkKind          = "serve_chunk"
	MaxServeDescriptorBytes = 4096
	MaxServeBytes           = 4 << 20
	MaxServeBytesPerSecond  = 4 << 20
	serveReadChunk          = 64 << 10
	serveMinimumMemory      = 256 << 10
)

var ErrServeUnknown = errors.New("UNKNOWN: original local send may have effects; query only")

// ServeDescriptor is product-local DATA, not a new Auth/SDK signed protocol.
// Work.Input binds its exact canonical bytes. RequestID is a single-use original
// requester nonce, independent of job ID. There is no path, URL or command.
type ServeDescriptor struct {
	Version        int     `json:"version"`
	ObjectID       string  `json:"objectId"`
	ObjectBinding  Binding `json:"objectBinding"`
	Offset         string  `json:"offset"`
	Length         string  `json:"length"`
	BytesPerSecond string  `json:"bytesPerSecond"`
	RequestID      string  `json:"requestId"`
	Requester      string  `json:"requester"`
	ExpiresAt      string  `json:"expiresAt"`
}

// ServeWriter is one owned authenticated transport, never an arbitrary path or
// destination. As with net.Conn, Close and SetWriteDeadline must be safe during
// Write, and Close must unblock Write. The executor waits for actual completion.
type ServeWriter interface {
	io.Writer
	SetWriteDeadline(time.Time) error
	Close() error
}

// ServeRequestAuthorizer is a trusted host boundary. It must validate the actual
// original job/limits, requester, nonce, expiry and evidence, bind the exact
// descriptor to that authenticated requester, and return ONLY that same request's
// already-held transport. It must respect ctx and leave no background work.
// VerifyServeRequest must be read-only: no writer, signing, durable nonce or
// external effect. OpenApprovedServe rechecks current admission before handing
// over the one already-held transport. Neither method may mutate its input.
// No JSON field, PUBLIC label, fixture signature or local UID grants this role.
// No original production request ABI is supplied today: only the explicitly
// named controlled factory is available, with CONTROLLED_SANDBOX records.
type ServeRequestAuthorizer interface {
	VerifyServeRequest(context.Context, Work, ServeDescriptor, []byte, []byte) error
	OpenApprovedServe(context.Context, Work, ServeDescriptor, []byte, []byte) (ServeWriter, error)
}

type ServeUsage struct {
	BytesRead          string `json:"bytesRead"`
	BytesWritten       string `json:"bytesWritten"`
	WallMicros         string `json:"wallMicros"`
	CPUServiceVerified bool   `json:"cpuServiceVerified"`
}

// LOCAL_WRITTEN is only local Write acceptance, never a peer acknowledgement,
// verified service, reward or finality. UNKNOWN is never automatically resent.
type ServeRecord struct {
	ReceiptID             string          `json:"receiptId"`
	Class                 string          `json:"class"`
	Work                  Work            `json:"work"`
	Request               ServeDescriptor `json:"request"`
	ObjectReceiptID       string          `json:"objectReceiptId"`
	State                 string          `json:"state"`
	ClaimedAt             string          `json:"claimedAt"`
	UpdatedAt             string          `json:"updatedAt"`
	Usage                 ServeUsage      `json:"usage"`
	Failure               string          `json:"failure,omitempty"`
	WriteOutcomeUncertain bool            `json:"writeOutcomeUncertain"`
	RemoteAcknowledged    bool            `json:"remoteAcknowledged"`
	Authority             bool            `json:"authority"`
}

type serveBounds struct {
	offset, length, rate, cpu uint64
	deadline                  time.Time
}

func decodeServe(w Work, input []byte) (ServeDescriptor, serveBounds, error) {
	var d ServeDescriptor
	var b serveBounds
	if len(input) == 0 || len(input) > MaxServeDescriptorBytes || !boundedMetadata(w) || !validID(w.Job) || !validID(w.Issuer) || !validBinding(w.Input) {
		return d, b, ErrInvalid
	}
	if w.Kind != ServeChunkKind {
		return d, b, ErrUnsupported
	}
	dec := json.NewDecoder(bytes.NewReader(input))
	dec.DisallowUnknownFields()
	if dec.Decode(&d) != nil {
		return d, b, ErrInvalid
	}
	var extra any
	if !errors.Is(dec.Decode(&extra), io.EOF) {
		return d, b, ErrInvalid
	}
	canonical, err := json.Marshal(d)
	if err != nil || !bytes.Equal(canonical, input) || d.Version != 1 || !validID(d.ObjectID) || !validID(d.RequestID) || !validID(d.Requester) || len(d.ExpiresAt) > 64 || !validBinding(d.ObjectBinding) || Bind(input) != w.Input {
		return d, b, ErrInvalid
	}
	size, e0 := strictUint(d.ObjectBinding.Bytes)
	offset, e1 := strictUint(d.Offset)
	length, e2 := strictUint(d.Length)
	rate, e3 := strictUint(d.BytesPerSecond)
	cpu, e4 := strictUint(w.Limits.CPUMilli)
	mem, e5 := strictUint(w.Limits.MemoryBytes)
	egress, e6 := strictUint(w.Limits.EgressBytes)
	ms, e7 := strictUint(w.Limits.DurationMillis)
	if e0 != nil || e1 != nil || e2 != nil || e3 != nil || e4 != nil || e5 != nil || e6 != nil || e7 != nil {
		return d, b, ErrInvalid
	}
	if size > MaxInputBytes || offset > size || length == 0 || length > MaxServeBytes || length > size-offset || rate == 0 || rate > MaxServeBytesPerSecond || cpu == 0 || cpu > 1000 || mem < serveMinimumMemory || mem > MaxMemoryBytes || w.Limits.StorageBytes != "0" || egress != length || ms == 0 || ms > MaxDurationMillis || length*1000 > rate*ms {
		return d, b, ErrLimit
	}
	// Expiry syntax is checked even for historical duplicate requests; liveness is
	// checked only for new sends so expired originals remain queryable.
	we, e8 := time.Parse(time.RFC3339Nano, w.ExpiresAt)
	de, e9 := time.Parse(time.RFC3339Nano, d.ExpiresAt)
	if e8 != nil || e9 != nil || de.After(we) {
		return d, b, ErrInvalid
	}
	b = serveBounds{offset: offset, length: length, rate: rate, cpu: cpu}
	return d, b, nil
}

func liveServeDeadline(w Work, d ServeDescriptor, now time.Time) (time.Time, error) {
	we, e1 := liveExpiry(w.ExpiresAt, now)
	de, e2 := liveExpiry(d.ExpiresAt, now)
	if e1 != nil || e2 != nil || de.After(we) {
		return time.Time{}, ErrInvalid
	}
	ms, _ := strictUint(w.Limits.DurationMillis)
	deadline := now.Add(time.Duration(ms) * time.Millisecond)
	if de.Before(deadline) {
		deadline = de
	}
	return deadline, nil
}

func serveFailure(err error) string {
	switch {
	case errors.Is(err, context.Canceled):
		return "CANCELLED"
	case errors.Is(err, context.DeadlineExceeded):
		return "DEADLINE"
	case errors.Is(err, ErrStopped):
		return "STOPPED"
	case errors.Is(err, ErrDenied):
		return "DENIED"
	case errors.Is(err, ErrInvalid):
		return "INVALID_REPORT"
	case errors.Is(err, ErrLimit):
		return "LIMIT"
	default:
		return "IO_OR_ADMISSION_FAILED"
	}
}

// Serve consumes one canonical job at most once. The durable claim precedes any
// effectful writer acquisition. Pure request verification happens before the
// claim, so unauthenticated requests cannot consume a durable nonce. An old
// UNKNOWN only returns its original record, never another call to admission,
// Write or a new nonce.
func (s *ChunkServer) Serve(ctx context.Context, w Work, input, evidence []byte) (ServeRecord, error) {
	var zero ServeRecord
	if s == nil || ctx == nil {
		return zero, ErrInvalid
	}
	cpu, err := strictUint(w.Limits.CPUMilli)
	if err != nil {
		return zero, ErrInvalid
	}
	budget, err := newIODuty(cpu)
	if err != nil {
		return zero, err
	}
	var d ServeDescriptor
	var b serveBounds
	if err = budget.record(ctx, func() error { var e error; d, b, e = decodeServe(w, input); return e }); err != nil {
		return zero, err
	}
	if len(evidence) == 0 || len(evidence) > 16<<10 {
		return zero, ErrInvalid
	}
	// Own all bytes supplied to the trusted boundary; the caller cannot mutate a
	// descriptor or proof while the actual admission/transport is in progress.
	var ownedInput, ownedEvidence []byte
	if err = budget.record(ctx, func() error {
		ownedInput = append([]byte(nil), input...)
		ownedEvidence = append([]byte(nil), evidence...)
		return nil
	}); err != nil {
		return zero, err
	}
	s.mu.Lock()
	if err = s.checkLocked(); err != nil {
		s.mu.Unlock()
		return zero, err
	}
	if rec, ok := s.data.Jobs[w.Job]; ok {
		s.mu.Unlock()
		if rec.Work != w || rec.Request != d {
			return zero, ErrConflict
		}
		if rec.State == "LOCAL_WRITTEN" {
			return rec, nil
		}
		return rec, ErrServeUnknown
	}
	if s.data.Stopped || s.closing {
		s.mu.Unlock()
		return zero, ErrStopped
	}
	if _, ok := s.data.Nonces[nonceKey(d.Requester, d.RequestID)]; ok {
		s.mu.Unlock()
		return zero, ErrConflict
	}
	if s.active != nil {
		s.mu.Unlock()
		return zero, ErrCapacity
	}
	if len(s.data.Jobs) >= maxServeRecords {
		s.mu.Unlock()
		return zero, ErrLimit
	}
	if err = ctx.Err(); err != nil {
		s.mu.Unlock()
		return zero, err
	}
	start := time.Now()
	deadline, e := liveServeDeadline(w, d, start)
	if e != nil {
		s.mu.Unlock()
		return zero, e
	}
	b.deadline = deadline
	opCtx, cancel := context.WithDeadline(ctx, b.deadline)
	op := &serveOperation{cancel: cancel, done: make(chan struct{})}
	s.active = op
	s.mu.Unlock()
	object, preflightErr := s.store.getPublicDuty(opCtx, d.ObjectID, budget)
	if preflightErr == nil && (object.Class != PublicObjectClass || object.ObjectID != d.ObjectID || object.Binding != d.ObjectBinding || object.Bytes != d.ObjectBinding.Bytes || !validID(object.ReceiptID)) {
		preflightErr = ErrInvalid
	}
	var verifyErr error
	var checkedInput Binding
	if preflightErr == nil {
		verifyErr = budget.run(opCtx, func() error { return s.authority.VerifyServeRequest(opCtx, w, d, ownedInput, ownedEvidence) })
	}
	if preflightErr == nil && verifyErr == nil {
		checkedInput, verifyErr = budget.bind(opCtx, ownedInput)
	}
	s.mu.Lock()
	if preflightErr != nil || verifyErr != nil || opCtx.Err() != nil || s.data.Stopped || s.closing {
		contextErr := opCtx.Err()
		s.active = nil
		cancel()
		close(op.done)
		s.mu.Unlock()
		if contextErr != nil {
			return zero, contextErr
		}
		if preflightErr != nil {
			return zero, preflightErr
		}
		if verifyErr != nil {
			return zero, errors.Join(ErrDenied, verifyErr)
		}
		return zero, ErrStopped
	}
	if err = s.checkLocked(); err != nil {
		s.active = nil
		cancel()
		close(op.done)
		s.mu.Unlock()
		return zero, err
	}
	if checkedInput != w.Input {
		s.active = nil
		cancel()
		close(op.done)
		s.mu.Unlock()
		return zero, ErrInvalid
	}
	rec := newServeRecord(w, d, object.ReceiptID, start)
	s.data.Jobs[w.Job] = rec
	s.data.Nonces[nonceKey(d.Requester, d.RequestID)] = w.Job
	if err = budget.record(context.WithoutCancel(opCtx), s.saveLocked); err != nil {
		s.active = nil
		cancel()
		close(op.done)
		s.mu.Unlock()
		return rec, err
	}
	s.mu.Unlock()
	var read, written uint64
	// Never sleep with s.mu held: Stop must retain and cancel this same op.
	runErr := budget.wait(opCtx, 0)
	defer func() { cancel() }()
	var writer ServeWriter
	var admissionErr error
	if admissionErr = errors.Join(opCtx.Err(), runErr); admissionErr == nil {
		admissionErr = budget.run(opCtx, func() error {
			var e error
			writer, e = s.authority.OpenApprovedServe(opCtx, w, d, ownedInput, ownedEvidence)
			return e
		})
	}
	if admissionErr != nil {
		runErr = errors.Join(ErrDenied, admissionErr)
	} else if writer == nil {
		runErr = ErrDenied
	}
	if writer != nil {
		if runErr == nil {
			runErr = opCtx.Err()
		}
		if runErr == nil {
			read, written, runErr = s.writeObject(opCtx, w, d, b, writer, start, budget)
		} else {
			_ = writer.Close()
		}
	}
	if opCtx.Err() != nil {
		runErr = opCtx.Err()
	}
	s.mu.Lock()
	rec = s.data.Jobs[w.Job]
	rec.Usage = ServeUsage{BytesRead: strconv.FormatUint(read, 10), BytesWritten: strconv.FormatUint(written, 10), WallMicros: strconv.FormatInt(time.Since(start).Microseconds(), 10)}
	rec.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
	if runErr == nil && !s.data.Stopped && written == b.length {
		rec.State = "LOCAL_WRITTEN"
		rec.WriteOutcomeUncertain = false
	} else {
		if runErr == nil {
			runErr = ErrStopped
		}
		rec.State = "UNKNOWN"
		rec.Failure = serveFailure(runErr)
		rec.WriteOutcomeUncertain = true
	}
	s.data.Jobs[w.Job] = rec
	if e = budget.record(context.WithoutCancel(opCtx), s.saveLocked); e != nil {
		runErr = errors.Join(runErr, e)
		rec.State = "UNKNOWN"
		rec.Failure = "PERSISTENCE_FAILED"
		rec.WriteOutcomeUncertain = true
		s.data.Jobs[w.Job] = rec
	}
	s.mu.Unlock()
	settleErr := budget.wait(opCtx, 0)
	s.mu.Lock()
	if settleErr != nil || opCtx.Err() != nil || s.data.Stopped || s.closing {
		if settleErr == nil {
			settleErr = opCtx.Err()
			if settleErr == nil {
				settleErr = ErrStopped
			}
		}
		runErr = errors.Join(runErr, settleErr)
		if rec.State == "LOCAL_WRITTEN" {
			rec.State = "UNKNOWN"
			rec.Failure = serveFailure(settleErr)
			rec.WriteOutcomeUncertain = true
			rec.Usage.WallMicros = strconv.FormatInt(time.Since(start).Microseconds(), 10)
			s.data.Jobs[w.Job] = rec
			// Mandatory failure retention is cleanup, never another send. It
			// remains owned until durable handling/Wait finishes after cancel.
			if e = s.saveLocked(); e != nil {
				runErr = errors.Join(runErr, e)
			}
		}
	}
	s.active = nil
	close(op.done)
	s.mu.Unlock()
	return rec, runErr
}

func (s *ChunkServer) writeObject(ctx context.Context, w Work, d ServeDescriptor, b serveBounds, writer ServeWriter, start time.Time, budget *ioDuty) (read, written uint64, err error) {
	// A watcher owns only this held writer, never a PID or a listener. Closing it
	// interrupts a blocked Write; completion below joins the watcher before return.
	var once sync.Once
	var closeErr error
	closeWriter := func() { once.Do(func() { closeErr = writer.Close() }) }
	if e := writer.SetWriteDeadline(b.deadline); e != nil {
		closeWriter()
		return 0, 0, e
	}
	watchStop := make(chan struct{})
	watchDone := make(chan struct{})
	transferStart := time.Now()
	go func() {
		defer close(watchDone)
		select {
		case <-ctx.Done():
			_ = writer.SetWriteDeadline(time.Now())
			closeWriter()
		case <-watchStop:
		}
	}()
	defer func() {
		closeWriter()
		close(watchStop)
		<-watchDone
		if err == nil && closeErr != nil {
			err = closeErr
		}
	}()
	for written < b.length {
		if err = ctx.Err(); err != nil {
			return
		}
		n := b.length - written
		if n > serveReadChunk {
			n = serveReadChunk
		}
		var chunk []byte
		chunk, err = s.store.readRangeDuty(ctx, d.ObjectID, b.offset+written, n, budget)
		if err != nil {
			return
		}
		read += uint64(len(chunk))
		if uint64(len(chunk)) != n {
			err = ErrInvalid
			return
		}
		for len(chunk) > 0 {
			// No initial bandwidth burst: reserve the complete next Write's byte budget
			// before calling it. Short writes retain their actual accepted count only.
			due := transferStart.Add(time.Duration((written + uint64(len(chunk))) * uint64(time.Second) / b.rate))
			if delay := time.Until(due); delay > 0 {
				timer := time.NewTimer(delay)
				select {
				case <-ctx.Done():
					timer.Stop()
					err = ctx.Err()
					return
				case <-timer.C:
				}
			}
			if err = ctx.Err(); err != nil {
				return
			}
			var accepted int
			var writeErr error
			phaseErr := budget.run(ctx, func() error { accepted, writeErr = writer.Write(chunk); return nil })
			if accepted < 0 || accepted > len(chunk) {
				err = ErrInvalid
				return
			}
			written += uint64(accepted)
			chunk = chunk[accepted:]
			s.mu.Lock()
			rec := s.data.Jobs[w.Job]
			rec.Usage.BytesRead = strconv.FormatUint(read, 10)
			rec.Usage.BytesWritten = strconv.FormatUint(written, 10)
			rec.Usage.WallMicros = strconv.FormatInt(time.Since(start).Microseconds(), 10)
			rec.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
			s.data.Jobs[w.Job] = rec
			saveErr := budget.record(context.WithoutCancel(ctx), s.saveLocked)
			s.mu.Unlock()
			if dutyErr := budget.wait(ctx, 0); dutyErr != nil {
				err = dutyErr
				return
			}
			if saveErr != nil {
				err = saveErr
				return
			}
			if phaseErr != nil {
				err = phaseErr
				return
			}
			if writeErr != nil {
				err = writeErr
				return
			}
			if accepted == 0 {
				err = io.ErrNoProgress
				return
			}
		}
	}
	object, e := s.store.getPublicDuty(ctx, d.ObjectID, budget)
	if e != nil {
		err = e
		return
	}
	if object.Binding != d.ObjectBinding || object.Class != "PUBLIC_CONTROLLED_OBJECT" {
		err = ErrInvalid
	}
	return
}
