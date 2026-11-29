package payproduct

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"
)

type diskEnvelope struct {
	Version int             `json:"version"`
	Payload json.RawMessage `json:"payload"`
	MAC     string          `json:"mac"`
}

type Store struct {
	// Request-scoped authorization shares the original durable Store and lock.
	parent            *Store
	authorize         func() (func(*Snapshot) error, error)
	consume           func(*Snapshot) error
	afterCommit       func()
	mu                sync.RWMutex
	path              string
	integrityKey      []byte
	data              Snapshot
	merchantAuthority atomic.Pointer[merchantAuthorityState]
}

func OpenStore(path string, integrityKey []byte) (*Store, error) {
	if len(integrityKey) < 32 {
		return nil, errors.New("pay product integrity key must contain at least 32 bytes")
	}
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		s := &Store{path: path, integrityKey: append([]byte(nil), integrityKey...), data: emptySnapshot()}
		s.publishMerchantAuthority()
		return s, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read pay product store: %w", err)
	}
	return decodeStoreBytes(path, raw, integrityKey)
}

func decodeStoreBytes(path string, raw, integrityKey []byte) (*Store, error) {
	if len(integrityKey) < 32 {
		return nil, errors.New("pay product integrity key must contain at least 32 bytes")
	}
	s := &Store{path: path, integrityKey: append([]byte(nil), integrityKey...), data: emptySnapshot()}
	var env diskEnvelope
	if err := strictJSON(raw, &env); err != nil {
		return nil, fmt.Errorf("decode pay product store: %w", err)
	}
	var compact bytes.Buffer
	if err := json.Compact(&compact, env.Payload); err != nil || env.Version != 1 || !hmac.Equal([]byte(env.MAC), []byte(s.mac(compact.Bytes()))) {
		return nil, errors.New("pay product store integrity check failed")
	}
	var fields map[string]json.RawMessage
	if err := strictJSON(env.Payload, &fields); err != nil {
		return nil, fmt.Errorf("decode pay product snapshot fields: %w", err)
	}
	// Sessions produced by the removed product-local Wallet verifier are never
	// migrated. Central Gateway assertions are short-lived and reconstructed.
	delete(fields, "walletChallenges")
	delete(fields, "walletSessions")
	migrated, err := json.Marshal(fields)
	if err != nil {
		return nil, err
	}
	if err := strictJSON(migrated, &s.data); err != nil {
		return nil, fmt.Errorf("decode pay product snapshot: %w", err)
	}
	if s.data.Version != 1 {
		return nil, fmt.Errorf("unsupported pay product snapshot version %d", s.data.Version)
	}
	s.normalize()
	s.publishMerchantAuthority()
	return s, nil
}

func emptySnapshot() Snapshot {
	return Snapshot{MerchantActions: map[string]MerchantActionRecord{}, BusinessDispatches: map[string]BusinessDispatchRecord{}, Version: 1, Merchants: map[string]Merchant{}, MerchantMembers: map[string]MerchantMember{}, ConsoleSessions: map[string]MerchantConsoleSession{}, GatewaySeen: map[string]time.Time{}, Catalog: map[string]CatalogItem{}, Invoices: map[string]Invoice{}, Refunds: map[string]RefundRequest{}, Disputes: map[string]Dispute{}, Deliveries: map[string]WebhookDelivery{}, AIRuns: map[string]AIRun{}, Idempotency: map[string]IdempotencyRecord{}, Nonces: map[string]NonceRecord{}, Sponsorships: map[string]SponsorshipQuote{}, BridgeTransfers: map[string]BridgeTransfer{}, RouteQuotes: map[string]PaymentRouteQuote{}, RecurringDrafts: map[string]RecurringDraft{}, SplitPayments: map[string]SplitPayment{}, QuantBills: map[string]QuantBill{}, Audit: []AuditEntry{}}
}
func (s *Store) normalize() {
	e := emptySnapshot()
	if s.data.MerchantActions == nil {
		s.data.MerchantActions = e.MerchantActions
	}
	if s.data.BusinessDispatches == nil {
		s.data.BusinessDispatches = e.BusinessDispatches
	}
	if s.data.Merchants == nil {
		s.data.Merchants = e.Merchants
	}
	if s.data.MerchantMembers == nil {
		s.data.MerchantMembers = e.MerchantMembers
	}
	if s.data.ConsoleSessions == nil {
		s.data.ConsoleSessions = e.ConsoleSessions
	}
	if s.data.GatewaySeen == nil {
		s.data.GatewaySeen = e.GatewaySeen
	}
	if s.data.Catalog == nil {
		s.data.Catalog = e.Catalog
	}
	if s.data.Invoices == nil {
		s.data.Invoices = e.Invoices
	}
	if s.data.Refunds == nil {
		s.data.Refunds = e.Refunds
	}
	if s.data.Disputes == nil {
		s.data.Disputes = e.Disputes
	}
	if s.data.Deliveries == nil {
		s.data.Deliveries = e.Deliveries
	}
	for id, delivery := range s.data.Deliveries {
		if delivery.Status == "failed" {
			at := delivery.UpdatedAt.UTC()
			delivery.Status = "dead_letter"
			delivery.DeadLetteredAt = &at
			delivery.NextAttemptAt = time.Time{}
			s.data.Deliveries[id] = delivery
		}
	}
	if s.data.AIRuns == nil {
		s.data.AIRuns = e.AIRuns
	}
	if s.data.Idempotency == nil {
		s.data.Idempotency = e.Idempotency
	}
	if s.data.Nonces == nil {
		s.data.Nonces = e.Nonces
	}
	if s.data.Sponsorships == nil {
		s.data.Sponsorships = e.Sponsorships
	}
	if s.data.BridgeTransfers == nil {
		s.data.BridgeTransfers = e.BridgeTransfers
	}
	if s.data.RouteQuotes == nil {
		s.data.RouteQuotes = e.RouteQuotes
	}
	if s.data.RecurringDrafts == nil {
		s.data.RecurringDrafts = e.RecurringDrafts
	}
	if s.data.SplitPayments == nil {
		s.data.SplitPayments = e.SplitPayments
	}
	if s.data.QuantBills == nil {
		s.data.QuantBills = e.QuantBills
	}
}

func (s *Store) View(fn func(Snapshot) error) error {
	if s.parent != nil {
		guard, err := s.authorize() // confidential authority I/O is outside locks
		if err != nil {
			return err
		}
		s.parent.mu.RLock()
		defer s.parent.mu.RUnlock()
		if err := guard(&s.parent.data); err != nil {
			return err
		}
		return fn(cloneSnapshot(s.parent.data))
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return fn(cloneSnapshot(s.data))
}
func (s *Store) Update(fn func(*Snapshot) error) error {
	if s.parent != nil {
		guard, err := s.authorize()
		if err != nil {
			return err
		}
		s.parent.mu.Lock()
		defer s.parent.mu.Unlock()
		next := cloneSnapshot(s.parent.data)
		if err := guard(&next); err != nil {
			return err
		}
		if err := s.consume(&next); err != nil {
			return err
		}
		if err := fn(&next); err != nil {
			return err
		}
		if err := s.parent.persist(next); err != nil {
			return err
		}
		s.parent.data = next
		s.parent.publishMerchantAuthority()
		s.afterCommit()
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	next := cloneSnapshot(s.data)
	if err := fn(&next); err != nil {
		return err
	}
	if err := s.persist(next); err != nil {
		return err
	}
	s.data = next
	s.publishMerchantAuthority()
	return nil
}
func (s *Store) persist(data Snapshot) error {
	payload, err := json.Marshal(data)
	if err != nil {
		return err
	}
	env := diskEnvelope{Version: 1, Payload: payload, MAC: s.mac(payload)}
	raw, err := json.MarshalIndent(env, "", "  ")
	if err != nil {
		return err
	}
	return atomicWritePrivateFile(s.path, raw)
}
func (s *Store) mac(payload []byte) string {
	h := hmac.New(sha256.New, s.integrityKey)
	_, _ = h.Write(payload)
	return hex.EncodeToString(h.Sum(nil))
}
func cloneSnapshot(in Snapshot) Snapshot {
	raw, _ := json.Marshal(in)
	var out Snapshot
	_ = json.Unmarshal(raw, &out)
	return out
}
func strictJSON(raw []byte, out any) error {
	if err := rejectAmbiguousJSON(raw); err != nil {
		return err
	}
	var shape any
	shapeDecoder := json.NewDecoder(bytes.NewReader(raw))
	shapeDecoder.UseNumber()
	if err := shapeDecoder.Decode(&shape); err != nil {
		return err
	}
	if err := rejectStructFieldAliases(shape, reflect.TypeOf(out), 0); err != nil {
		return err
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(out); err != nil {
		return err
	}
	var extra any
	if err := dec.Decode(&extra); !errors.Is(err, io.EOF) {
		if err == nil {
			return errors.New("multiple JSON values")
		}
		return err
	}
	return nil
}

// encoding/json matches struct fields case-insensitively. Two differently
// spelled keys must not set the same DTO field; map keys remain case-sensitive.
func rejectStructFieldAliases(value any, typ reflect.Type, depth int) error {
	if typ == nil || depth > 64 {
		return nil
	}
	for typ.Kind() == reflect.Pointer {
		typ = typ.Elem()
	}
	if reflect.PointerTo(typ).Implements(reflect.TypeOf((*json.Unmarshaler)(nil)).Elem()) {
		return nil
	}
	switch typ.Kind() {
	case reflect.Struct:
		object, ok := value.(map[string]any)
		if !ok {
			return nil
		}
		type field struct {
			name  string
			typ   reflect.Type
			index string
		}
		fields := make([]field, 0, typ.NumField())
		var collect func(reflect.Type, string, int)
		collect = func(t reflect.Type, prefix string, level int) {
			if level > 64 {
				return
			}
			for i := 0; i < t.NumField(); i++ {
				f := t.Field(i)
				if f.PkgPath != "" {
					continue
				}
				name := strings.Split(f.Tag.Get("json"), ",")[0]
				if name == "-" {
					continue
				}
				index := fmt.Sprintf("%s/%d", prefix, i)
				embedded := f.Type
				for embedded.Kind() == reflect.Pointer {
					embedded = embedded.Elem()
				}
				if f.Anonymous && name == "" && embedded.Kind() == reflect.Struct && !reflect.PointerTo(embedded).Implements(reflect.TypeOf((*json.Unmarshaler)(nil)).Elem()) {
					collect(embedded, index, level+1)
					continue
				}
				if name == "" {
					name = f.Name
				}
				fields = append(fields, field{name, f.Type, index})
			}
		}
		collect(typ, "", 0)
		seen := map[string]bool{}
		for name, child := range object {
			selected := -1
			for i, f := range fields {
				if f.name == name {
					selected = i
					break
				}
			}
			if selected < 0 {
				for i, f := range fields {
					if strings.EqualFold(f.name, name) {
						selected = i
						break
					}
				}
			}
			if selected < 0 {
				continue
			}
			f := fields[selected]
			if seen[f.index] {
				return errors.New("multiple JSON fields address the same DTO field")
			}
			seen[f.index] = true
			if err := rejectStructFieldAliases(child, f.typ, depth+1); err != nil {
				return err
			}
		}
	case reflect.Map:
		if typ.Key().Kind() != reflect.String {
			return nil
		}
		if object, ok := value.(map[string]any); ok {
			for _, child := range object {
				if err := rejectStructFieldAliases(child, typ.Elem(), depth+1); err != nil {
					return err
				}
			}
		}
	case reflect.Slice, reflect.Array:
		if array, ok := value.([]any); ok {
			for _, child := range array {
				if err := rejectStructFieldAliases(child, typ.Elem(), depth+1); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

// Reject duplicate decoded object names (including escaped aliases) before
// typed decoding, which otherwise silently keeps the last occurrence.
func rejectAmbiguousJSON(raw []byte) error {
	if !utf8.Valid(raw) {
		return errors.New("invalid JSON UTF-8")
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var read func(int) error
	read = func(depth int) error {
		if depth > 64 {
			return errors.New("JSON nesting exceeds bound")
		}
		token, err := dec.Token()
		if err != nil {
			return err
		}
		switch token {
		case json.Delim('{'):
			seen := map[string]bool{}
			for dec.More() {
				key, err := dec.Token()
				name, ok := key.(string)
				if err != nil || !ok || seen[name] {
					return errors.New("duplicate or invalid JSON field")
				}
				seen[name] = true
				if err = read(depth + 1); err != nil {
					return err
				}
			}
			_, err = dec.Token()
			return err
		case json.Delim('['):
			for dec.More() {
				if err = read(depth + 1); err != nil {
					return err
				}
			}
			_, err = dec.Token()
			return err
		}
		return nil
	}
	if err := read(0); err != nil {
		return err
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return errors.New("multiple JSON values")
	}
	return nil
}
