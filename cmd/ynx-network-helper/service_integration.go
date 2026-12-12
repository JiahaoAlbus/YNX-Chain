package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"path/filepath"
	"sync"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/contribution"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/nativeconsent"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/ownednode"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/participation"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/resourceauthority"
)

// This channel authenticates its native caller using kernel peer credentials.
// It grants no authority to a browser and never accepts a caller UID in JSON.
// Production effect handlers remain unavailable until their original authority
// adapters exist. A permission request is not an approval or execution permit.
type nodeConsent interface {
	Confirm(context.Context, ownednode.Intent, string) error
}

func startNativeService(ctx context.Context, directory string, service *participation.Service, node *ownednode.Manager, resource *contribution.Runner, consent ...nodeConsent) (*localipc.Server, error) {
	return startNativeServiceWithSource(ctx, directory, service, node, resource, nil, consent...)
}

func startNativeServiceWithSource(ctx context.Context, directory string, service *participation.Service, node *ownednode.Manager, resource *contribution.Runner, source *resourceauthority.Owner, consent ...nodeConsent) (*localipc.Server, error) {
	return startNativeServiceWithStopOwner(ctx, directory, service, node, resource, source, &resourceStopOwner{}, consent...)
}

func startNativeServiceWithStopOwner(ctx context.Context, directory string, service *participation.Service, node *ownednode.Manager, resource *contribution.Runner, source *resourceauthority.Owner, stopOwner *resourceStopOwner, consent ...nodeConsent) (*localipc.Server, error) {
	if resource != nil && resource.OwnsOriginalSource() && source != nil {
		return nil, errors.New("original resource Source has conflicting owners")
	}
	if len(consent) > 1 {
		return nil, errors.New("one trusted native visible consent producer required")
	}
	var prompt nodeConsent
	if len(consent) == 1 {
		prompt = consent[0]
	}
	if stopOwner == nil {
		return nil, errors.New("original resource stop owner required")
	}
	return localipc.Start(ctx, localipc.Config{Directory: directory, Handler: func(ctx context.Context, peer localipc.Peer, r localipc.Request) (localipc.Result, error) {
		if !peer.Verified() {
			return localipc.Result{}, errors.New("native identity required")
		}
		switch r.Operation {
		case "status":
			activity := nativeActivity(peer, service, node, resource)
			state := "disabled"
			if activity.Resource.Code == "UNAVAILABLE" {
				state = "unavailable"
			}
			if source != nil {
				s := source.Observe(ctx)
				activity.Resource.Source = &localipc.ResourceSourceActivity{Code: s.Code, NativeLinked: s.NativeLinked, Current: s.Current, PartialAcquired: s.PartialAcquired, CleanupPending: s.CleanupPending, PhysicalComplete: s.PhysicalComplete, FirstCauseCode: s.FirstCauseCode}
			}
			return localipc.Result{Status: &localipc.Status{Service: "YNX Network", NodeControl: "unavailable", ResourceContribution: state, Activity: activity}}, nil
		case "request_permission":
			return localipc.Result{Permission: &localipc.PermissionResult{State: "unsupported"}}, nil
		case "node_stop_original_bound_get_v3":
			if !ownednode.OriginalStopRecoveryAvailable() {
				return packNativeNode(nil, "UNSUPPORTED", nodeCapabilitySet{})
			}
			if node != nil {
				return nativeNode(ctx, node, peer, r, prompt)
			}
			var in struct {
				OperationID   string `json:"operationID"`
				BindingSHA256 string `json:"bindingSHA256"`
			}
			if err := nativeDecode(r.Payload, &in); err != nil {
				return localipc.Result{}, err
			}
			original, err := ownednode.OriginalStopColdLookupBound(peer, filepath.Join(filepath.Dir(directory), ownednode.DirectoryName), in.OperationID, in.BindingSHA256)
			if err != nil {
				return packNativeNode(nil, "UNKNOWN", nodeCapabilitySet{})
			}
			return packNativeNode(original, original.State, nodeCapabilitySet{})
		case "node_stop_original_get_v2":
			if !ownednode.OriginalStopRecoveryAvailable() {
				return packNativeNode(nil, "UNSUPPORTED", nodeCapabilitySet{})
			}
			if node != nil {
				return nativeNode(ctx, node, peer, r, prompt)
			}
			var in struct {
				OperationID string `json:"operationID"`
			}
			if err := nativeDecode(r.Payload, &in); err != nil {
				return localipc.Result{}, err
			}
			state, err := ownednode.OriginalStopColdLookup(peer, filepath.Join(filepath.Dir(directory), ownednode.DirectoryName), in.OperationID)
			if err != nil {
				return packNativeNode(nil, "UNKNOWN", nodeCapabilitySet{})
			}
			return packNativeNode(nil, state, nodeCapabilitySet{})
		case "resource_review", "resource_review_cancel":

			return nativeResourceReview(ctx, source, r, resource)
		default:
			if len(r.Operation) >= 9 && r.Operation[:9] == "resource_" {
				return nativeResource(ctx, resource, r, stopOwner, source)
			}
			if len(r.Operation) >= 5 && r.Operation[:5] == "node_" {
				return nativeNode(ctx, node, peer, r, prompt)
			}
			return nativeParticipation(ctx, service, r)
		}
	}})
}

func nativeResource(ctx context.Context, runner *contribution.Runner, r localipc.Request, stopOwner *resourceStopOwner, sources ...*resourceauthority.Owner) (localipc.Result, error) {
	var source *resourceauthority.Owner
	if len(sources) > 1 {
		return localipc.Result{}, errors.New("one original resource owner required")
	}
	if len(sources) == 1 {
		source = sources[0]
	}
	if r.Operation == "resource_list" || r.Operation == "resource_get" {
		return nativeResourceHistory(ctx, runner, r, source)
	}
	if r.Operation == "resource_current" {
		return nativeResourceCurrent(ctx, runner, r)
	}
	var empty struct{}
	if err := nativeDecode(r.Payload, &empty); err != nil {
		return localipc.Result{}, err
	}
	if runner == nil && (source == nil || (r.Operation != "resource_stop" && r.Operation != "resource_status")) {
		return localipc.Result{}, errors.New("resource runner unavailable")
	}
	code := "OK"
	switch r.Operation {
	case "resource_stop":
		var stopRunner func(context.Context) error
		var closeSource func(context.Context) (bool, error)
		var sealSource func()
		if runner != nil {
			stopRunner = runner.StopContribution
		}
		if source != nil {
			closeSource = source.Close
			sealSource = source.Seal
		}
		code = stopOwner.stop(ctx, r.ID, stopRunner, closeSource, sealSource)
	case "resource_status", "resource_meter":
	default:
		return localipc.Result{}, errors.New("unsupported resource operation")
	}
	stopState := stopOwner.snapshot()
	stopRequestID := stopOwner.requestID()
	stopObservation := stopState
	if stopState == "NO_SESSION_RECORD" {
		// A fresh process cannot prove the outcome of a previous stop.
		stopObservation = "UNKNOWN"
	}
	// The original stop may be holding the runner lock. Do not turn a
	// canceled/pending stop response into another unbounded synchronous wait.
	if stopState == "PENDING" || stopState == "UNKNOWN" || r.Operation == "resource_stop" && code == "UNKNOWN" {
		raw, err := json.Marshal(map[string]any{"code": "UNKNOWN", "stopOperation": stopObservation, "stopRecord": stopState, "stopRequestId": stopRequestID, "productionEnabled": false, "meter": nil, "capabilities": resourceCapabilitySet{}})
		return localipc.Result{Payload: raw}, err
	}
	var meter *contribution.Meter
	if runner != nil {
		if observed, readable := runner.ReadResourceMeter(); readable {
			meter = &observed
		}
	}
	if meter == nil && r.Operation != "resource_stop" {
		code = "UNAVAILABLE"
	}
	raw, err := json.Marshal(map[string]any{"code": code, "stopOperation": stopObservation, "stopRecord": stopState, "stopRequestId": stopRequestID, "productionEnabled": false, "containment": contribution.ProcessContainmentSupport(), "meter": meter, "capabilities": resourceCapabilitiesForRead(runner, source, meter != nil)})
	return localipc.Result{Payload: raw}, err
}

// One original stop per helper lifetime. Caller cancellation changes only the
// wait, not the retained stop or its result; no new stop is dispatched on read.
type resourceStopOwner struct {
	mu      sync.Mutex
	done    chan struct{}
	result  string
	id      string
	retired bool
	first   error
}

func (o *resourceStopOwner) firstCause() error {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.first
}

func (o *resourceStopOwner) requestID() string {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.id
}

// The helper shutdown waits for the original selected operation, rather than
// starting another drain or closing its Source underneath it.
func (o *resourceStopOwner) waitOriginal() string {
	o.mu.Lock()
	o.retired = true
	done := o.done
	o.mu.Unlock()
	if done == nil {
		return "NO_SESSION_RECORD"
	}
	<-done
	return o.snapshot()
}

func (o *resourceStopOwner) snapshot() string {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.done == nil {
		return "NO_SESSION_RECORD"
	}
	if o.result == "" {
		return "PENDING"
	}
	return o.result
}

func (o *resourceStopOwner) stop(ctx context.Context, id string, runner func(context.Context) error, source func(context.Context) (bool, error), seals ...func()) string {
	o.mu.Lock()
	if o.done == nil {
		if o.retired || ctx.Err() != nil {
			o.mu.Unlock()
			return "UNKNOWN"
		}
		o.done = make(chan struct{})
		o.id = id
		go func() {
			result, cause := stopNativeResourceDetailed(context.Background(), runner, source, seals...)
			o.mu.Lock()
			o.result = result
			o.first = cause
			close(o.done)
			o.mu.Unlock()
		}()
	} else if o.id != id {
		o.mu.Unlock()
		return "UNKNOWN"
	}
	done := o.done
	o.mu.Unlock()
	select {
	case <-done:
		return o.snapshot()
	case <-ctx.Done():
		return "UNKNOWN"
	}
}

func stopNativeResource(ctx context.Context, stopRunner func(context.Context) error, closeSource func(context.Context) (bool, error), seals ...func()) string {
	code, _ := stopNativeResourceDetailed(ctx, stopRunner, closeSource, seals...)
	return code
}

func stopNativeResourceDetailed(ctx context.Context, stopRunner func(context.Context) error, closeSource func(context.Context) (bool, error), seals ...func()) (string, error) {
	if len(seals) > 1 {
		return "UNKNOWN", errors.New("resource stop has multiple Source sealers")
	}
	if len(seals) == 1 && seals[0] != nil {
		seals[0]()
	}
	// Runner owns any original worker and claims that borrow the Source. Its
	// physical drain must finish before the sole Source owner can close it.
	if stopRunner != nil {
		if err := stopRunner(ctx); err != nil {
			return "UNKNOWN", err
		}
	}
	if closeSource != nil {
		complete, err := closeSource(ctx)
		if !complete {
			return "UNKNOWN", errors.Join(errors.New("resource Source physical close unconfirmed"), err)
		}
		if err != nil {
			return "RETIRED_WITH_PRIOR_FAILURE", err
		}
	}
	return "OK", nil
}

func packNativeNode(value any, code string, capabilities nodeCapabilitySet) (localipc.Result, error) {
	raw, err := json.Marshal(map[string]any{"code": code, "node": value, "productionGrant": false, "capabilities": capabilities})
	return localipc.Result{Payload: raw}, err
}

type nativeNodeStatusReader interface {
	RefreshSynchronization(context.Context, localipc.Peer) (ownednode.Synchronization, error)
	Status(localipc.Peer) (ownednode.Status, error)
}

func readNativeNodeStatus(ctx context.Context, node nativeNodeStatusReader, peer localipc.Peer, payload []byte, prompt nodeConsent) (localipc.Result, error) {
	var empty struct{}
	if err := nativeDecode(payload, &empty); err != nil {
		return localipc.Result{}, err
	}
	// Refresh failure cannot hide valid lifecycle or log state. Only a bound
	// isolated child can issue a synchronization request.
	_, _ = node.RefreshSynchronization(ctx, peer)
	status, err := node.Status(peer)
	if err != nil {
		return packNativeNode(nil, "UNAVAILABLE", nodeCapabilitySet{})
	}
	return packNativeNode(status, "OK", nodeCapabilitiesFromStatus(status, nodeConsentPresent(prompt)))
}

func nativeNode(ctx context.Context, node *ownednode.Manager, peer localipc.Peer, r localipc.Request, prompt nodeConsent) (localipc.Result, error) {
	if r.Operation == "node_public_runtime_check" {
		var in publicRuntimeCheckInput
		if err := nativeDecode(r.Payload, &in); err != nil {
			return localipc.Result{}, err
		}
		result, err := checkBoundPublicRuntime(in)
		if err != nil {
			return packNativeNode(nil, "PUBLIC_CHECK_REJECTED", nodeCapabilitySet{})
		}
		return packNativeNode(result, "PUBLIC_BYTES_CHECKED_NO_AUTHORITY", nodeCapabilitySet{})
	}
	if r.Operation == "node_stop_original_bound_get_v3" {
		if !ownednode.OriginalStopRecoveryAvailable() {
			return packNativeNode(nil, "UNSUPPORTED", nodeCapabilitySet{})
		}
		if node == nil {
			return packNativeNode(nil, "NOT_SUPPLIED", nodeCapabilitySet{})
		}
		var in struct {
			OperationID   string `json:"operationID"`
			BindingSHA256 string `json:"bindingSHA256"`
		}
		if err := nativeDecode(r.Payload, &in); err != nil {
			return localipc.Result{}, err
		}
		original, err := node.OriginalStopLookupBound(peer, in.OperationID, in.BindingSHA256)
		if err != nil {
			return packNativeNode(nil, "UNKNOWN", nodeCapabilitySet{})
		}
		return packNativeNode(original, original.State, nodeCapabilitySet{})
	}
	if r.Operation == "node_stop_original_v2" || r.Operation == "node_stop_original_get_v2" {
		// No user prompt, manager mutation or execution while the original source,
		// old-version fence and full recovery implementation remain unqualified.
		if !ownednode.OriginalStopRecoveryAvailable() {
			return packNativeNode(nil, "UNSUPPORTED", nodeCapabilitySet{})
		}
		if node == nil {
			return packNativeNode(nil, "NOT_SUPPLIED", nodeCapabilitySet{})
		}
		if r.Operation == "node_stop_original_get_v2" {
			var in struct {
				OperationID string `json:"operationID"`
			}
			if err := nativeDecode(r.Payload, &in); err != nil {
				return localipc.Result{}, err
			}
			state, err := node.OriginalStopLookup(peer, in.OperationID)
			if err != nil {
				return packNativeNode(nil, "UNKNOWN", nodeCapabilitySet{})
			}
			return packNativeNode(nil, state, nodeCapabilitySet{})
		}
		var in struct {
			Intent        ownednode.Intent `json:"intent"`
			RunID         string           `json:"runId"`
			BindingSHA256 string           `json:"bindingSHA256"`
		}
		if err := nativeDecode(r.Payload, &in); err != nil {
			return localipc.Result{}, err
		}
		if !ownednode.OriginalStopBindingMatches(r.ID, in.Intent, in.RunID, in.BindingSHA256) {
			return packNativeNode(nil, "DENIED", nodeCapabilitySet{})
		}
		if prompt == nil {
			return packNativeNode(nil, "CONSENT_UNAVAILABLE", nodeCapabilitySet{})
		}
		if err := node.StopOriginalNative(ctx, peer, r.ID, in.Intent, in.RunID, in.BindingSHA256, prompt); err != nil {
			return packNativeNode(nil, "UNKNOWN", nodeCapabilitySet{})
		}
		return packNativeNode(nil, "COMPLETED", nodeCapabilitySet{})
	}

	pack := func(value any, code string) (localipc.Result, error) {
		return packNativeNode(value, code, nodeCapabilities(node, peer, prompt))
	}
	if node == nil {
		return pack(nil, "NOT_SUPPLIED")
	}
	if r.Operation == "node_restart" {
		var empty struct{}
		if err := nativeDecode(r.Payload, &empty); err != nil {
			return localipc.Result{}, err
		}
		status, err := node.Status(peer)
		if err != nil {
			return pack(nil, "UNAVAILABLE")
		}
		if !status.ProcessOwned || status.Stage != "running" {
			return pack(nil, "NOT_RUNNING")
		}
		if !status.ProductionSupported && status.Mode == "production" {
			return pack(nil, "UNSUPPORTED")
		}
		if prompt == nil {
			return pack(nil, "CONSENT_UNAVAILABLE")
		}
		_, err = node.RestartNative(ctx, peer, prompt)
		if errors.Is(err, nativeconsent.ErrCancelled) || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			return pack(nil, "CANCELLED")
		}
		if errors.Is(err, nativeconsent.ErrBusy) {
			return pack(nil, "BUSY")
		}
		if errors.Is(err, ownednode.ErrOriginalReleaseMissing) {
			return pack(nil, "UNSUPPORTED")
		}
		if errors.Is(err, ownednode.ErrReconcile) {
			return pack(nil, "RECONCILING")
		}
		if err != nil {
			return pack(nil, "DENIED")
		}
		return pack(nil, "OK")
	}
	if r.Operation == "node_status" {
		return readNativeNodeStatus(ctx, node, peer, r.Payload, prompt)
	}
	if r.Operation == "node_artifact" {
		var empty struct{}
		if err := nativeDecode(r.Payload, &empty); err != nil {
			return localipc.Result{}, err
		}
		status, err := node.Status(peer)
		if err != nil {
			return pack(nil, "UNAVAILABLE")
		}
		if status.Stage == "not_installed" {
			return pack(nil, "NOT_INSTALLED")
		}
		artifact, err := node.ManagedArtifactReadback(peer)
		if err != nil {
			return pack(nil, "RECONCILING")
		}
		return pack(artifact, "OK")
	}
	if r.Operation == "node_prepare" {
		var in struct {
			Action         string `json:"action"`
			ArtifactSHA256 string `json:"artifactSHA256"`
		}
		if err := nativeDecode(r.Payload, &in); err != nil {
			return localipc.Result{}, err
		}
		intent, err := node.Prepare(peer, in.Action, in.ArtifactSHA256)
		if err != nil {
			return pack(nil, "DENIED")
		}
		return pack(intent, "PREPARED")
	}
	// Only a fresh decision from the fixed native visible producer may reach
	// Approve. The IPC caller supplies an exact intent, never an allow boolean.
	var intent ownednode.Intent
	if err := nativeDecode(r.Payload, &intent); err != nil {
		return localipc.Result{}, err
	}
	actions := map[string]string{"node_install": "install", "node_start": "start", "node_stop": "stop"}
	action, known := actions[r.Operation]
	if !known || intent.Action != action {
		return pack(nil, "DENIED")
	}
	current, err := node.Prepare(peer, action, intent.ArtifactSHA256)
	if err != nil || current != intent {
		return pack(nil, "DENIED")
	}
	status, err := node.Status(peer)
	if err != nil {
		return pack(nil, "UNAVAILABLE")
	}
	// Do not ask a person to authorize an effect that the original release
	// gate cannot perform. Stop remains possible only for an owned local run.
	if !status.ProductionSupported && status.Mode == "production" && action != "stop" {
		return pack(nil, "UNSUPPORTED")
	}
	if action == "stop" && !status.ProcessOwned && status.Stage != "starting" {
		if status.Stage == "reconcile_required" {
			return pack(nil, "RECONCILING")
		}
		return pack(nil, "NOT_RUNNING")
	}
	if prompt == nil {
		return pack(nil, "CONSENT_UNAVAILABLE")
	}
	approval, err := node.ApproveNative(ctx, peer, intent, prompt)
	if err != nil {
		if errors.Is(err, nativeconsent.ErrCancelled) || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			return pack(nil, "CANCELLED")
		}
		if errors.Is(err, nativeconsent.ErrBusy) {
			return pack(nil, "BUSY")
		}
		return pack(nil, "DENIED")
	}
	if ctx.Err() != nil {
		return pack(nil, "CANCELLED")
	}
	switch r.Operation {
	case "node_install":
		err = node.Install(ctx, peer, intent, approval)
	case "node_start":
		_, err = node.Start(ctx, peer, intent, approval)
	case "node_stop":
		err = node.Stop(ctx, peer, intent, approval)
	default:
		return localipc.Result{}, errors.New("unsupported node operation")
	}
	if errors.Is(err, ownednode.ErrOriginalReleaseMissing) {
		return pack(nil, "UNSUPPORTED")
	}
	if errors.Is(err, ownednode.ErrReconcile) {
		return pack(nil, "RECONCILING")
	}
	if err != nil {
		return pack(nil, "DENIED")
	}
	return pack(nil, "OK")
}

func nativeDecode(raw []byte, out any) error {
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if err := d.Decode(out); err != nil {
		return err
	}
	if d.Decode(new(any)) != io.EOF {
		return errors.New("trailing native request")
	}
	return nil
}
func nativeParticipation(ctx context.Context, service *participation.Service, r localipc.Request) (localipc.Result, error) {
	pack := func(entry any, code string) (localipc.Result, error) {
		caps := participationCapabilities(service)
		if original, ok := entry.(participation.Entry); ok && original.ID != "" {
			caps = participationEntryCapabilities(caps, original, code)
		} else {
			entry = nil
			caps.Submit = false
		}
		raw, err := json.Marshal(map[string]any{"code": code, "entry": entry, "walletApproval": false, "authority": false, "capabilities": caps})
		return localipc.Result{Payload: raw}, err
	}
	if r.Operation == "participation_list" {
		cursor, limit, err := decodeParticipationHistory(r.Payload)
		if err != nil {
			return localipc.Result{}, err
		}
		page, code := participation.HistoryPage{Entries: []participation.HistoryEntry{}}, "NOT_SUPPLIED"
		if service != nil {
			page, err = service.ListHistory(cursor, limit)
			code = historyCode(err)
		}
		caps := participationCapabilities(service)
		if code != "OK" {
			caps.Submit = false
		}
		raw, err := json.Marshal(struct {
			Code string `json:"code"`
			participation.HistoryPage
			WalletApproval bool                       `json:"walletApproval"`
			Authority      bool                       `json:"authority"`
			Capabilities   participationCapabilitySet `json:"capabilities"`
		}{Code: code, HistoryPage: page, Capabilities: caps})
		return localipc.Result{Payload: raw}, err
	}
	if r.Operation == "participation_resolve" {
		requestID, err := decodeParticipationResolve(r.Payload)
		if err != nil {
			return localipc.Result{}, err
		}
		code := "NOT_SUPPLIED"
		var value any
		caps := participationCapabilities(service)
		caps.Submit = false
		if service != nil {
			entry, found, err := service.ResolveRequest(requestID)
			code = historyCode(err)
			if err == nil && !found {
				code = "NOT_FOUND"
			} else if err == nil {
				value = entry
				caps = participationEntryCapabilities(caps, entry, code)
			}
		}
		raw, err := json.Marshal(map[string]any{"code": code, "entry": value, "resolvedRequestId": requestID, "authority": false, "walletApproval": false, "capabilities": caps})
		return localipc.Result{Payload: raw}, err
	}
	if service == nil {
		return pack(nil, "NOT_SUPPLIED")
	}
	codeFor := func(err error) string {
		switch {
		case err == nil:
			return "OK"
		case errors.Is(err, participation.ErrSourceMethodNotAllowed):
			return "SOURCE_METHOD_NOT_ALLOWED"
		case errors.Is(err, participation.ErrUnsupported):
			return "UNSUPPORTED"
		case errors.Is(err, participation.ErrUnknown):
			return "UNKNOWN"
		case errors.Is(err, participation.ErrRevoked):
			return "REVOKED"
		case errors.Is(err, participation.ErrConflict):
			return "CONFLICT"
		case errors.Is(err, participation.ErrStale):
			return "STALE"
		case errors.Is(err, participation.ErrUnavailable):
			return "UNAVAILABLE"
		case errors.Is(err, participation.ErrCancelled):
			return "CANCELLED"
		case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
			return "CANCELLED"
		default:
			return "INVALID"
		}
	}
	if r.Operation == "participation_prepare" {
		var req participation.Request
		if err := nativeDecode(r.Payload, &req); err != nil {
			return localipc.Result{}, err
		}
		entry, err := service.Prepare(ctx, req)
		return pack(entry, codeFor(err))
	}
	if r.Operation == "participation_revoke" {
		var req struct{}
		if err := nativeDecode(r.Payload, &req); err != nil {
			return localipc.Result{}, err
		}
		err := service.Revoke()
		return pack(nil, codeFor(err))
	}
	var req struct {
		ID string `json:"id"`
	}
	if err := nativeDecode(r.Payload, &req); err != nil || req.ID == "" {
		return localipc.Result{}, errors.New("participation request ID required")
	}
	switch r.Operation {
	case "participation_review":
		review, err := service.Review(ctx, req.ID)
		caps := participationEntryCapabilities(participationCapabilities(service), review.Entry, codeFor(err))
		caps.Submit = caps.Submit && review.ConditionStatus == "CURRENT_RPC_REPORTED" && review.Current != nil && review.WalletAdapterConfigured && !review.OriginalEffectMayExist && !review.LocalDispatchCancelled
		raw, encodeErr := json.Marshal(map[string]any{"code": codeFor(err), "review": review, "walletApproval": false, "authority": false, "capabilities": caps})
		return localipc.Result{Payload: raw}, encodeErr
	case "participation_cancel":
		entry, err := service.Cancel(req.ID)
		return pack(entry, codeFor(err))
	case "participation_get":
		entry, ok, err := service.ReadEntry(ctx, req.ID)
		if err != nil {
			return pack(nil, codeFor(err))
		}
		if !ok {
			return pack(nil, "NOT_FOUND")
		}
		return pack(entry, "OK")
	case "participation_submit":
		entry, err := service.Submit(ctx, req.ID)
		return pack(entry, codeFor(err))
	case "participation_reconcile":
		entry, err := service.Reconcile(ctx, req.ID)
		if entry.ID == "" {
			return pack(nil, codeFor(err))
		}
		return pack(entry, codeFor(err))
	default:
		return localipc.Result{}, errors.New("unsupported native operation")
	}
}
