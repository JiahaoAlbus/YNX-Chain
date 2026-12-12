package contribution

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"sort"
	"strconv"

	"github.com/JiahaoAlbus/YNX-Chain/internal/productstore"
)

const DefaultResourceHistoryLimit = 20
const MaxResourceHistoryLimit = 50
const MaxResourceHistoryCursorBytes = 512
const MaxResourceHistoryWireBytes = 8 << 10
const resourceHistoryPageBudget = 7 << 10 // reserves original IPC payload flags/caps
const maxResourceHistoryJournalBytes = 4 << 20

var ErrHistoryUnavailable = errors.New("UNAVAILABLE: original resource history owner/snapshot unavailable")
var ErrHistoryStale = errors.New("STALE: original resource history snapshot changed")

// Public historical projection only. Missing source times remain explicit null.
// No nonce, consent/claim originals, protected handle, signatures or raw errors.
type HistorySummary struct {
	ID              string  `json:"id"`
	Kind            string  `json:"kind"`
	State           string  `json:"state"`
	Class           string  `json:"class"`
	InputBytes      string  `json:"inputBytes"`
	BytesRead       string  `json:"bytesRead"`
	WallMicros      string  `json:"wallMicros"`
	ReceiptID       *string `json:"receiptId"`
	VerifiedAt      *string `json:"verifiedAt"`
	CreatedAt       *string `json:"createdAt"`
	UpdatedAt       *string `json:"updatedAt"`
	FailureRecorded bool    `json:"failureRecorded"`
	FailureCode     *string `json:"failureCode"`
}
type HistoryReceipt struct {
	ID            string `json:"id"`
	Job           string `json:"job"`
	Class         string `json:"class"`
	Result        Result `json:"result"`
	VerifiedBytes string `json:"verifiedBytes"`
	VerifiedAt    string `json:"verifiedAt"`
}
type HistoryDetail struct {
	HistorySummary
	Work     Work            `json:"work"`
	Manifest Binding         `json:"manifest"`
	Result   *Result         `json:"result"`
	Receipt  *HistoryReceipt `json:"receipt"`
}
type HistoryPage struct {
	Entries    []HistorySummary `json:"entries"`
	NextCursor string           `json:"nextCursor,omitempty"`
}
type resourceHistoryCursor struct {
	Version  int    `json:"version"`
	Snapshot string `json:"snapshot"`
	After    string `json:"after"`
}

func publicHistoryRecord(id string, record Record) HistoryDetail {
	class := SandboxClass
	if record.Original != nil {
		class = OriginalLocalClass
	}
	failure := publicHistoryFailure(record)
	row := HistorySummary{ID: id, Kind: record.Work.Kind, State: record.State, Class: class, InputBytes: record.Work.Input.Bytes, BytesRead: strconv.FormatUint(record.Usage.BytesRead, 10), WallMicros: strconv.FormatUint(record.Usage.WallMicros, 10), FailureRecorded: failure != nil, FailureCode: failure}
	var receipt *HistoryReceipt
	if p := record.Receipt; p != nil {
		value, at := p.ID, p.VerifiedAt
		row.ReceiptID = &value
		row.VerifiedAt = &at
		row.Class = p.Class
		receipt = &HistoryReceipt{p.ID, p.Job, p.Class, p.Result, strconv.FormatUint(p.VerifiedBytes, 10), p.VerifiedAt}
	}
	var result *Result
	if validRecordResult(record) {
		value := record.Result
		result = &value
	}
	return HistoryDetail{row, record.Work, record.Manifest, result, receipt}
}

func sameHistorySnapshot(expected, actual os.FileInfo) bool {
	return os.SameFile(expected, actual) && expected.Mode() == actual.Mode() &&
		expected.Size() == actual.Size() && expected.ModTime().Equal(actual.ModTime())
}

// historyLocked compares the same original in-memory journal with its actual
// durable record under the same mutex/owner. It neither heals nor saves state.
func (r *Runner) historyLocked(ctx context.Context) ([]HistoryDetail, error) {
	if ctx == nil {
		return nil, ErrInvalid
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if r.closed || r.persistenceErr != nil || r.lock == nil || r.lock.Check() != nil || r.data.Version != 1 || r.data.Jobs == nil || r.data.Nonces == nil || len(r.data.Jobs) > maxRecords || len(r.data.Jobs) != len(r.data.Nonces) {
		return nil, ErrHistoryUnavailable
	}
	info, err := os.Lstat(r.path)
	if err != nil {
		return nil, ErrHistoryUnavailable
	}
	raw, err := readHistorySnapshot(r.path, info)
	if err != nil {
		return nil, ErrHistoryUnavailable
	}
	var stored journal
	legacy, err := productstore.DecodeSnapshot(raw, &stored)
	if err != nil || legacy {
		return nil, ErrHistoryUnavailable
	}
	memory, _ := json.Marshal(r.data)
	disk, _ := json.Marshal(stored)
	if !bytes.Equal(memory, disk) {
		return nil, ErrHistoryUnavailable
	}
	ids := make([]string, 0, len(r.data.Jobs))
	for id := range r.data.Jobs {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	rows := make([]HistoryDetail, 0, len(ids))
	for _, id := range ids {
		record := r.data.Jobs[id]
		if validateStoredRecord(id, record, r.data.Nonces) != nil {
			return nil, ErrHistoryUnavailable
		}
		rows = append(rows, publicHistoryRecord(id, record))
	}
	current, err := os.Lstat(r.path)
	if err != nil || !sameHistorySnapshot(info, current) || r.lock.Check() != nil {
		return nil, ErrHistoryUnavailable
	}
	if err = ctx.Err(); err != nil {
		return nil, err
	}
	return rows, nil
}

// ListHistory is a same-owner read, including stopped/UNKNOWN records. A cursor
// binds the complete PUBLIC snapshot, so a changed job/usage/state/receipt must
// be explicitly refreshed rather than mixing pages from different snapshots.
func (r *Runner) ListHistory(ctx context.Context, cursor string, limit int) (HistoryPage, error) {
	out := HistoryPage{Entries: []HistorySummary{}}
	if r == nil {
		return out, ErrHistoryUnavailable
	}
	if limit == 0 {
		limit = DefaultResourceHistoryLimit
	}
	if limit < 1 || limit > MaxResourceHistoryLimit || len(cursor) > MaxResourceHistoryCursorBytes {
		return out, ErrInvalid
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	rows, err := r.historyLocked(ctx)
	if err != nil {
		return out, err
	}
	raw, _ := json.Marshal(struct {
		Journal string
		Records []HistoryDetail
	}{r.path, rows})
	digest := sha256.Sum256(raw)
	snapshot := hex.EncodeToString(digest[:])
	start := 0
	if cursor != "" {
		decoded, e := base64.RawURLEncoding.DecodeString(cursor)
		if e != nil || base64.RawURLEncoding.EncodeToString(decoded) != cursor {
			return out, ErrInvalid
		}
		var position resourceHistoryCursor
		decoder := json.NewDecoder(bytes.NewReader(decoded))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&position) != nil || decoder.Decode(new(any)) != io.EOF {
			return out, ErrInvalid
		}
		canonical, _ := json.Marshal(position)
		if !bytes.Equal(canonical, decoded) || position.Version != 1 || len(position.Snapshot) != 64 || !validID(position.After) {
			return out, ErrInvalid
		}
		if position.Snapshot != snapshot {
			return out, ErrHistoryStale
		}
		found := false
		for i, row := range rows {
			if row.ID == position.After {
				start, found = i+1, true
				break
			}
		}
		if !found {
			return out, ErrInvalid
		}
	}
	index := start
	for index < len(rows) && len(out.Entries) < limit {
		candidate := HistoryPage{Entries: append(append([]HistorySummary{}, out.Entries...), rows[index].HistorySummary)}
		if index+1 < len(rows) {
			encoded, _ := json.Marshal(resourceHistoryCursor{1, snapshot, rows[index].ID})
			candidate.NextCursor = base64.RawURLEncoding.EncodeToString(encoded)
		}
		encoded, _ := json.Marshal(candidate)
		if len(encoded) > resourceHistoryPageBudget {
			if len(out.Entries) == 0 {
				return out, ErrHistoryUnavailable
			}
			break
		}
		out = candidate
		index++
	}
	return out, nil
}
func (r *Runner) GetHistory(ctx context.Context, id string) (HistoryDetail, bool, error) {
	if !validID(id) {
		return HistoryDetail{}, false, ErrInvalid
	}
	if r == nil {
		return HistoryDetail{}, false, ErrHistoryUnavailable
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	rows, err := r.historyLocked(ctx)
	if err != nil {
		return HistoryDetail{}, false, err
	}
	for _, row := range rows {
		if row.ID == id {
			encoded, _ := json.Marshal(row)
			if len(encoded) > resourceHistoryPageBudget {
				return HistoryDetail{}, false, ErrHistoryUnavailable
			}
			return row, true, nil
		}
	}
	return HistoryDetail{}, false, nil
}
