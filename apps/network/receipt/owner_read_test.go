package receipt

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/productstore"
)

func publicOwnerReceipt(at string) ClientReceipt {
	tx := "0x" + strings.Repeat("1", 64)
	view, _ := json.Marshal(ProofView{TxID: tx, Height: "19", Level: RPCOnly, Source: "PUBLIC fixed report", Reason: "NOT_SUPPLIED", Detail: "PUBLIC original first cause"})
	return ClientReceipt{TxID: tx, ObservedAt: at, ContextPin: "PUBLIC old context", View: view, Report: json.RawMessage(`{"amount":9007199254740993}`), ReportText: `{"amount":9007199254740993}`}
}
func TestReceiptOwnerReadDuplicateSaveAfterLockLoss(t *testing.T) {
	path := filepath.Join(t.TempDir(), "private", "receipts.json")
	store, err := OpenReceiptStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	original, err := store.Save(publicOwnerReceipt("2030-01-01T00:00:00Z"))
	if err != nil {
		t.Fatal(err)
	}
	before, _ := os.ReadFile(path)
	if err = os.Rename(path+".owner.lock", path+".owner.lock.PUBLIC-held"); err != nil {
		t.Fatal(err)
	}
	duplicate, err := store.Save(original)
	after, _ := os.ReadFile(path)
	if err == nil || duplicate.ReceiptID != "" {
		t.Fatalf("lost original owner reported duplicate save success: receipt=%s error=%v", duplicate.ReceiptID, err)
	}
	if string(before) != string(after) {
		t.Fatal("duplicate changed durable original")
	}
}
func TestReceiptOwnerReadActualTimestampOrder(t *testing.T) {
	times := []string{"2030-01-01T00:00:00Z", "2030-01-01T00:00:00.1Z", "2030-01-01T00:30:00+01:00", "2030-01-01T01:00:00+01:00"}
	dir := filepath.Join(t.TempDir(), "private")
	store, err := OpenReceiptStore(filepath.Join(dir, "receipts.json"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	snapshot := historySnapshot{Version: 1, Records: map[string]Observation{}}
	for i, at := range times {
		r := publicOwnerReceipt(at)
		if _, err = store.Save(r); err != nil {
			t.Fatal(err)
		}
		o := Observation{TxID: r.TxID, Height: "19", ReportedLevel: RPCOnly, Source: "PUBLIC fixture only", ContextPin: strings.Repeat(string(rune('a'+i)), 64), ObservedAt: at, Historical: true}
		snapshot.Records[observationID(o)] = o
	}
	path := filepath.Join(dir, "history.json")
	if err = productstore.Save(path, snapshot); err != nil {
		t.Fatal(err)
	}
	history, err := OpenHistory(path)
	if err != nil {
		t.Fatal(err)
	}
	defer history.Close()
	verify := func(name string, at []string, ids []string) {
		t.Helper()
		if !sort.SliceIsSorted(at, func(i, j int) bool {
			a, _ := time.Parse(time.RFC3339Nano, at[i])
			b, _ := time.Parse(time.RFC3339Nano, at[j])
			if a.Equal(b) {
				return ids[i] < ids[j]
			}
			return a.After(b)
		}) {
			t.Fatalf("%s sorted RFC3339 text instead of original time: %v", name, at)
		}
	}
	var at, ids []string
	for _, r := range store.List() {
		at = append(at, r.ObservedAt)
		ids = append(ids, r.ReceiptID)
	}
	verify("receipts", at, ids)
	at = nil
	ids = nil
	for _, r := range history.List() {
		at = append(at, r.ObservedAt)
		ids = append(ids, observationID(r))
	}
	verify("history", at, ids)
}

func TestReceiptOwnerReadCheckedContextColdAndDetach(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "private")
	hp, rp := filepath.Join(dir, "history.json"), filepath.Join(dir, "receipts.json")
	history, err := OpenHistory(hp)
	if err != nil {
		t.Fatal(err)
	}
	defer history.Close()
	store, err := OpenReceiptStore(rp)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	ctx := context.Background()
	empty, err := history.ReadList(ctx)
	if err != nil || empty == nil || len(empty) != 0 {
		t.Fatal(empty, err)
	}
	summaries, err := store.ReadList(ctx)
	if err != nil || summaries == nil || len(summaries) != 0 {
		t.Fatal(summaries, err)
	}
	if value, found, err := store.ReadReceipt(ctx, strings.Repeat("a", 64)); err != nil || found || value.ReceiptID != "" {
		t.Fatal(value, found, err)
	}
	original, err := store.Save(publicOwnerReceipt("2030-01-01T00:00:00.1Z"))
	if err != nil {
		t.Fatal(err)
	}
	var view ProofView
	_ = json.Unmarshal(original.View, &view)
	if err = history.Observe(view, original.ContextPin); err != nil {
		t.Fatal(err)
	}
	observations, err := history.ReadList(ctx)
	if err != nil || len(observations) != 1 {
		t.Fatal(observations, err)
	}
	hBefore, _ := os.ReadFile(hp)
	rBefore, _ := os.ReadFile(rp)
	value, found, err := store.ReadReceipt(ctx, original.ReceiptID)
	if err != nil || !found || !reflect.DeepEqual(value, original) {
		t.Fatal(value, found, err)
	}
	value.View[0] = '!'
	value.Report[0] = '!'
	observations[0].Source = "caller mutated"
	if got, ok, e := store.ReadReceipt(ctx, original.ReceiptID); e != nil || !ok || !reflect.DeepEqual(got, original) {
		t.Fatal("read alias mutated original", got, e)
	}
	if rows, e := history.ReadList(ctx); e != nil || len(rows) != 1 || rows[0].Source != view.Source {
		t.Fatal(rows, e)
	}
	for _, cancelled := range []bool{false, true} {
		var c context.Context
		var cancel context.CancelFunc
		expected := context.DeadlineExceeded
		if cancelled {
			c, cancel = context.WithCancel(ctx)
			expected = context.Canceled
			cancel()
		} else {
			c, cancel = context.WithDeadline(ctx, time.Now().Add(-time.Second))
			defer cancel()
		}
		if _, e := history.ReadList(c); !errors.Is(e, expected) {
			t.Fatal(e)
		}
		if _, e := store.ReadList(c); !errors.Is(e, expected) {
			t.Fatal(e)
		}
		if _, _, e := store.ReadReceipt(c, original.ReceiptID); !errors.Is(e, expected) {
			t.Fatal(e)
		}
	}
	if _, e := history.ReadList(nil); !errors.Is(e, ErrInvalidRead) {
		t.Fatal(e)
	}
	if _, e := store.ReadList(nil); !errors.Is(e, ErrInvalidRead) {
		t.Fatal(e)
	}
	for _, id := range []string{"", "../private", strings.Repeat("g", 64)} {
		if _, _, e := store.ReadReceipt(ctx, id); !errors.Is(e, ErrInvalidRead) {
			t.Fatal(id, e)
		}
	}
	if err = history.Close(); err != nil {
		t.Fatal(err)
	}
	if err = store.Close(); err != nil {
		t.Fatal(err)
	}
	if _, e := history.ReadList(ctx); !errors.Is(e, ErrReadUnavailable) {
		t.Fatal("closed history read", e)
	}
	if _, e := store.ReadList(ctx); !errors.Is(e, ErrReadUnavailable) {
		t.Fatal("closed receipt list", e)
	}
	if _, _, e := store.ReadReceipt(ctx, original.ReceiptID); !errors.Is(e, ErrReadUnavailable) {
		t.Fatal("closed receipt get", e)
	}
	coldHistory, err := OpenHistory(hp)
	if err != nil {
		t.Fatal(err)
	}
	defer coldHistory.Close()
	coldStore, err := OpenReceiptStore(rp)
	if err != nil {
		t.Fatal(err)
	}
	defer coldStore.Close()
	got, ok, err := coldStore.ReadReceipt(ctx, original.ReceiptID)
	if err != nil || !ok || !reflect.DeepEqual(got, original) {
		t.Fatal("cold receipt changed original/firstcause", got, err)
	}
	rows, err := coldHistory.ReadList(ctx)
	if err != nil || len(rows) != 1 || !rows[0].Historical || rows[0].ReportedLevel != RPCOnly || rows[0].Source != view.Source {
		t.Fatal(rows, err)
	}
	hAfter, _ := os.ReadFile(hp)
	rAfter, _ := os.ReadFile(rp)
	if !bytes.Equal(hBefore, hAfter) || !bytes.Equal(rBefore, rAfter) {
		t.Fatal("reads/cold reopen rewrote original snapshot")
	}
	var absentHistory *History
	var absentStore *ReceiptStore
	if _, e := absentHistory.ReadList(ctx); !errors.Is(e, ErrReadUnavailable) {
		t.Fatal(e)
	}
	if _, e := absentStore.ReadList(ctx); !errors.Is(e, ErrReadUnavailable) {
		t.Fatal(e)
	}
}

func TestReceiptOwnerReadLockLossAndPhysicalSaveError(t *testing.T) {
	t.Run("owner-loss", func(t *testing.T) {
		dir := filepath.Join(t.TempDir(), "private")
		history, err := OpenHistory(filepath.Join(dir, "history.json"))
		if err != nil {
			t.Fatal(err)
		}
		defer history.Close()
		store, err := OpenReceiptStore(filepath.Join(dir, "receipts.json"))
		if err != nil {
			t.Fatal(err)
		}
		defer store.Close()
		original, err := store.Save(publicOwnerReceipt("2030-01-01T00:00:00Z"))
		if err != nil {
			t.Fatal(err)
		}
		var view ProofView
		_ = json.Unmarshal(original.View, &view)
		if err = history.Observe(view, original.ContextPin); err != nil {
			t.Fatal(err)
		}
		if err = os.Rename(history.path+".owner.lock", history.path+".owner.lock.PUBLIC-held"); err != nil {
			t.Fatal(err)
		}
		if err = os.Rename(store.path+".owner.lock", store.path+".owner.lock.PUBLIC-held"); err != nil {
			t.Fatal(err)
		}
		if _, e := history.ReadList(context.Background()); !errors.Is(e, ErrReadUnavailable) {
			t.Fatal(e)
		}
		if _, e := store.ReadList(context.Background()); !errors.Is(e, ErrReadUnavailable) {
			t.Fatal(e)
		}
		if _, _, e := store.ReadReceipt(context.Background(), original.ReceiptID); !errors.Is(e, ErrReadUnavailable) {
			t.Fatal(e)
		}
	})
	t.Run("physical-save-error", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "private", "receipts.json")
		store, err := OpenReceiptStore(path)
		if err != nil {
			t.Fatal(err)
		}
		defer store.Close()
		original, err := store.Save(publicOwnerReceipt("2030-01-01T00:00:00Z"))
		if err != nil {
			t.Fatal(err)
		}
		before, _ := os.ReadFile(path)
		saved := path + ".PUBLIC-original"
		if err = os.Rename(path, saved); err != nil {
			t.Fatal(err)
		}
		if err = os.Mkdir(path, 0700); err != nil {
			t.Fatal(err)
		}
		failed, err := store.Save(publicOwnerReceipt("2030-01-01T00:00:01Z"))
		if err == nil || failed.ReceiptID != "" {
			t.Fatal("real productstore failure returned save success", failed, err)
		}
		t.Logf("PUBLIC original physical Save error preserved: %v", err)
		rows, e := store.ReadList(context.Background())
		if e != nil || len(rows) != 1 || rows[0].ReceiptID != original.ReceiptID {
			t.Fatal("failed write replaced last successful historical record", rows, e)
		}
		after, _ := os.ReadFile(saved)
		if !bytes.Equal(before, after) {
			t.Fatal("prior original file changed")
		}
		// Remove ONLY the empty directory created by this PUBLIC fault, restore its
		// same original file for normal close/reopen; no unknown user file is erased.
		if err = os.Remove(path); err != nil {
			t.Fatal(err)
		}
		if err = os.Rename(saved, path); err != nil {
			t.Fatal(err)
		}
	})
}

func TestReceiptOwnerReadConcurrentClose(t *testing.T) {
	path := filepath.Join(t.TempDir(), "private", "receipts.json")
	store, err := OpenReceiptStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	original, err := store.Save(publicOwnerReceipt("2030-01-01T00:00:00Z"))
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	bad := make(chan error, 3)
	for i := 0; i < 3; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < 50; j++ {
				got, ok, e := store.ReadReceipt(context.Background(), original.ReceiptID)
				if e != nil {
					if !errors.Is(e, ErrReadUnavailable) {
						bad <- e
						return
					}
				} else if !ok || !reflect.DeepEqual(got, original) {
					bad <- errors.New("concurrent read changed original")
					return
				}
			}
		}()
	}
	if err = store.Close(); err != nil {
		t.Fatal(err)
	}
	wg.Wait()
	close(bad)
	for e := range bad {
		t.Fatal(e)
	}
	if _, _, e := store.ReadReceipt(context.Background(), original.ReceiptID); !errors.Is(e, ErrReadUnavailable) {
		t.Fatal(e)
	}
}
