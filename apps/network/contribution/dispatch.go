package contribution

// This is the controlled composition of the actual fixed worker, managed
// object store and authenticated-request consumer. It is not a production
// Source factory and does not register kinds in the original SDK/NoIO domain.
import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"time"
)

type TaskRecord struct {
	Work              Work               `json:"work"`
	Manifest          Binding            `json:"manifest"`
	Consent           Binding            `json:"consent"`
	State             string             `json:"state"`
	Class             string             `json:"class"`
	Authority         bool               `json:"authority"`
	ProductionEnabled bool               `json:"productionEnabled"`
	Rewards           string             `json:"rewards"`
	ClaimedAt         string             `json:"claimedAt"`
	UpdatedAt         string             `json:"updatedAt"`
	Compute           *Receipt           `json:"compute,omitempty"`
	Store             *StoreChunkReceipt `json:"store,omitempty"`
	Serve             *ServeRecord       `json:"serve,omitempty"`
	Failure           string             `json:"failure,omitempty"`
}

// TaskManifestPayload is a separate controlled domain for store/serve. Existing
// verify/histogram/compute signatures keep their exact original bytes.
func TaskManifestPayload(w Work) []byte {
	if w.Kind != StoreChunkKind && w.Kind != ServeChunkKind {
		return ManifestPayload(w)
	}
	b, _ := json.Marshal(struct {
		Domain string `json:"domain"`
		Work   Work   `json:"work"`
	}{"YNX_NETWORK_MANAGED_PUBLIC_TASK_SANDBOX_V1", w})
	return b
}

func (d *ControlledTaskDispatcher) validate(ctx context.Context, w Work, c Consent, input, evidence []byte) (context.Context, context.CancelFunc, error) {
	if ctx == nil || !boundedMetadata(w) || !validID(w.Job) || !validID(w.Issuer) || !validID(c.Principal) || !validID(c.Nonce) || !c.Allow || c.Job != w.Job || c.Limits != w.Limits || c.Manifest != Bind(TaskManifestPayload(w)) || Bind(input) != w.Input {
		return nil, nil, ErrInvalid
	}
	if len(input) == 0 || len(input) > MaxInputBytes || len(evidence) > 16384 {
		return nil, nil, ErrLimit
	}
	if err := ctx.Err(); err != nil {
		return nil, nil, err
	}
	we, e1 := liveExpiry(w.ExpiresAt, time.Now())
	ce, e2 := liveExpiry(c.ExpiresAt, time.Now())
	if e1 != nil || e2 != nil || ce.After(we) {
		return nil, nil, ErrInvalid
	}
	ms, e3 := strictUint(w.Limits.DurationMillis)
	cpu, e4 := strictUint(w.Limits.CPUMilli)
	mem, e5 := strictUint(w.Limits.MemoryBytes)
	_, e6 := strictUint(w.Limits.StorageBytes)
	_, e7 := strictUint(w.Limits.EgressBytes)
	if e3 != nil || e4 != nil || e5 != nil || e6 != nil || e7 != nil || ms == 0 || ms > MaxDurationMillis || cpu == 0 || cpu > 1000 || mem == 0 || mem > MaxMemoryBytes {
		return nil, nil, ErrLimit
	}
	switch w.Kind {
	case "verify_chunk", PublicBlockHistogramKind, BoundedComputeKind:
		if _, err := checkWork(w, c, len(input), time.Now()); err != nil {
			return nil, nil, err
		}
		if w.Kind == BoundedComputeKind {
			if _, _, err := decodeCompute(input); err != nil {
				return nil, nil, err
			}
		}
	case StoreChunkKind:
		if d.objects == nil {
			return nil, nil, ErrUnsupported
		}
		_, data, err := decodeStoreInput(input)
		if err != nil {
			return nil, nil, err
		}
		if w.Limits.EgressBytes != "0" || mem < uint64(4*len(input)+len(data)+(128<<10)) {
			return nil, nil, ErrLimit
		}
		storage, _ := strictUint(w.Limits.StorageBytes)
		if storage < d.objects.reservation(uint64(len(data))) {
			return nil, nil, ErrLimit
		}
	case ServeChunkKind:
		if d.server == nil {
			return nil, nil, ErrUnsupported
		}
		if _, _, err := decodeServe(w, input); err != nil {
			return nil, nil, err
		}
	default:
		return nil, nil, ErrUnsupported
	}
	deadline := time.Now().Add(time.Duration(ms) * time.Millisecond)
	if ce.Before(deadline) {
		deadline = ce
	}
	opCtx, cancel := context.WithDeadline(ctx, deadline)
	return opCtx, cancel, nil
}

// Run verifies the original manifest and exact user consent before claiming a
// nonce or executing a task. Only one task is admitted across all three real
// executors. A retained job is lookup-only; neither UNKNOWN nor a lost response
// can trigger a new child, file write or transport acquisition.
func (d *ControlledTaskDispatcher) Run(ctx context.Context, w Work, c Consent, manifestSig, consentSig, input, evidence []byte) (TaskRecord, error) {
	if d == nil {
		return TaskRecord{}, ErrDenied
	}
	d.mu.Lock()
	if err := d.checkLocked(); err != nil {
		d.mu.Unlock()
		return TaskRecord{}, err
	}
	if old, ok := d.data.Jobs[w.Job]; ok {
		if old.Work != w || old.Manifest != c.Manifest || old.Consent != Bind(ConsentPayload(c)) {
			d.mu.Unlock()
			return TaskRecord{}, ErrConflict
		}
		d.mu.Unlock()
		return cloneTaskRecord(old), nil
	}
	if d.data.Stopped || d.closing {
		d.mu.Unlock()
		return TaskRecord{}, ErrStopped
	}
	if d.active != nil {
		d.mu.Unlock()
		return TaskRecord{}, ErrCapacity
	}
	d.mu.Unlock()
	// All slices crossing trusted interfaces are detached, so caller mutation
	// cannot change bytes after admission. They are bounded by the checks above.
	if len(input) > MaxInputBytes || len(evidence) > 16384 || len(manifestSig) == 0 || len(manifestSig) > 65536 || len(consentSig) == 0 || len(consentSig) > 65536 {
		return TaskRecord{}, ErrInvalid
	}
	input = bytes.Clone(input)
	evidence = bytes.Clone(evidence)
	manifestSig = bytes.Clone(manifestSig)
	consentSig = bytes.Clone(consentSig)
	opCtx, cancel, err := d.validate(ctx, w, c, input, evidence)
	if err != nil {
		return TaskRecord{}, err
	}
	defer cancel()
	if err = d.fixed.authorizer.VerifyManifest(opCtx, w.Issuer, TaskManifestPayload(w), manifestSig); err != nil {
		return TaskRecord{}, ErrDenied
	}
	if err = d.fixed.authorizer.VerifyConsent(opCtx, c.Principal, ConsentPayload(c), consentSig); err != nil {
		return TaskRecord{}, ErrDenied
	}
	if w.Kind == ServeChunkKind {
		request, _, _ := decodeServe(w, input)
		if err = d.server.authority.VerifyServeRequest(opCtx, w, request, bytes.Clone(input), bytes.Clone(evidence)); err != nil {
			return TaskRecord{}, ErrDenied
		}
	}
	if err = opCtx.Err(); err != nil {
		return TaskRecord{}, err
	}
	d.mu.Lock()
	if err = d.checkLocked(); err != nil {
		d.mu.Unlock()
		return TaskRecord{}, err
	}
	if d.data.Stopped || d.closing {
		d.mu.Unlock()
		return TaskRecord{}, ErrStopped
	}
	if d.active != nil {
		d.mu.Unlock()
		return TaskRecord{}, ErrCapacity
	}
	if _, ok := d.data.Jobs[w.Job]; ok {
		d.mu.Unlock()
		return TaskRecord{}, ErrConflict
	}
	nonce := objectNonce(nonceKey(c.Principal, c.Nonce))
	if _, ok := d.data.Nonces[nonce]; ok {
		d.mu.Unlock()
		return TaskRecord{}, ErrConflict
	}
	if len(d.data.Jobs) >= maxObjectRecords {
		d.mu.Unlock()
		return TaskRecord{}, ErrCapacity
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	record := TaskRecord{Work: w, Manifest: c.Manifest, Consent: Bind(ConsentPayload(c)), State: "STARTED", Class: SandboxClass, Rewards: "NOT_AUTHORIZED", ClaimedAt: now, UpdatedAt: now}
	d.data.Jobs[w.Job] = record
	d.data.Nonces[nonce] = w.Job
	op := &dispatchOperation{cancel: cancel, done: make(chan struct{})}
	d.active = op
	if err = d.saveLocked(); err != nil {
		record.State = "UNKNOWN"
		record.Failure = "PERSISTENCE_FAILED"
		d.data.Jobs[w.Job] = record
		d.active = nil
		close(op.done)
		d.mu.Unlock()
		return cloneTaskRecord(record), err
	}
	d.mu.Unlock()
	defer func() { d.mu.Lock(); d.active = nil; close(op.done); d.mu.Unlock() }()
	switch w.Kind {
	case StoreChunkKind:
		var result StoreChunkReceipt
		// The store accepts an original ASCII nonce reference, not the private
		// JSON tuple. Its digest retains the principal+nonce binding without
		// leaking the raw consent nonce or inventing a new replay identity.
		result, err = d.objects.Put(opCtx, w, nonce, input)
		if err == nil {
			record.Store = &result
			record.State = "LOCAL_STORED_AND_READ_BACK"
		}
	case ServeChunkKind:
		var result ServeRecord
		result, err = d.server.Serve(opCtx, w, input, evidence)
		if result.Work.Job == w.Job {
			record.Serve = &result
		}
		if err == nil && result.State == "LOCAL_WRITTEN" {
			record.State = "LOCAL_WRITTEN"
		} else if err == nil {
			err = ErrServeUnknown
		}
	default:
		_, err = d.fixed.StartContribution(opCtx, w, c, manifestSig, consentSig, input)
		if err == nil {
			err = d.fixed.waitExecution(opCtx, w.Job)
			if err != nil {
				err = errors.Join(err, d.fixed.Wait(context.Background()))
			}
		}
		if err == nil {
			original, found := d.fixed.Record(w.Job)
			if !found {
				err = ErrInvalid
			} else {
				var result Receipt
				result, err = d.fixed.VerifyWorkReceipt(opCtx, w.Job, original.Result, input)
				if err == nil {
					record.Compute = &result
					record.State = "LOCAL_COMPUTE_VERIFIED"
				}
			}
		}
	}
	// Completion is local only. A cancellation racing an external effect leaves
	// UNKNOWN even when the child has produced a local result; there is no replay.
	if err == nil {
		err = opCtx.Err()
	}
	if err != nil {
		record.State = "UNKNOWN"
		record.Failure = serveFailure(err)
	}
	record.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
	d.mu.Lock()
	d.data.Jobs[w.Job] = record
	saveErr := d.saveLocked()
	if saveErr != nil {
		record.State = "UNKNOWN"
		record.Failure = "PERSISTENCE_FAILED"
		d.data.Jobs[w.Job] = record
	}
	d.mu.Unlock()
	return cloneTaskRecord(record), errors.Join(err, saveErr)
}

func cloneTaskRecord(v TaskRecord) TaskRecord {
	raw, _ := json.Marshal(v)
	var out TaskRecord
	_ = json.Unmarshal(raw, &out)
	return out
}

func sameTaskRecord(a, b TaskRecord) bool {
	x, _ := json.Marshal(a)
	y, _ := json.Marshal(b)
	return bytes.Equal(x, y)
}
