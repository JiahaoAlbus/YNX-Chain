package contribution

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

func TestObjectStoreCPUDutyObserved(t *testing.T) {
	for _, cpu := range []string{"1000", "10"} {
		s := objectTestStore(t, 8<<20)
		w, input := objectTestWork("PUBLIC-cpu-"+cpu, "PUBLIC-cpu-object", objectTestData(t, 64<<10))
		w.Limits.CPUMilli = cpu
		var before, after syscall.Rusage
		if e := syscall.Getrusage(syscall.RUSAGE_SELF, &before); e != nil {
			t.Fatal(e)
		}
		start := time.Now()
		receipt, e := s.Put(context.Background(), w, "PUBLIC-cpu-nonce", input)
		elapsed := time.Since(start)
		if x := syscall.Getrusage(syscall.RUSAGE_SELF, &after); x != nil {
			t.Fatal(x)
		}
		used := time.Duration(after.Utime.Nano() + after.Stime.Nano() - before.Utime.Nano() - before.Stime.Nano())
		t.Logf("PUBLIC actual Put cpuMilli=%s wall=%v processCPU=%v receipt=%t error=%v; process measurement includes runtime overhead, not OS quota/service proof", cpu, elapsed, used, receipt.ID != "", e)
		if e != nil {
			t.Fatal(e)
		}
	}
}

func TestObjectStoreCPUDutyMeasuredSharedBudgetAndCancellation(t *testing.T) {
	data := objectTestData(t, 256<<10)
	budget, err := newIODuty(100)
	if err != nil {
		t.Fatal(err)
	}
	start := budget.start
	for i := 0; i < 2; i++ {
		got, e := budget.bind(context.Background(), data)
		if e != nil || got != Bind(data) {
			t.Fatal(got, e)
		}
	}
	if budget.active <= 0 || budget.start != start || time.Since(start)+time.Millisecond < budget.active*1000/time.Duration(budget.cpu) {
		t.Fatal("real processing debt was reset/unpaid", budget.active, time.Since(start))
	}
	full, err := newIODuty(1000)
	if err != nil {
		t.Fatal(err)
	}
	if got, e := full.bind(context.Background(), data); e != nil || got != Bind(data) || full.active != 0 {
		t.Fatal("1000 did not retain no-wait behavior", e)
	}
	low, err := newIODuty(1)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if _, e := low.bind(ctx, bytes.Repeat(data, 4)); !errors.Is(e, context.DeadlineExceeded) {
		t.Fatal("expired measured debt reported completion", e)
	}
	t.Logf("PUBLIC measured processing=%v, shared wall=%v, cpuMilli=%d; actual phase clock, cooperative only", budget.active, time.Since(start), budget.cpu)
}

func TestObjectStoreCPUDutyActualReadAndPreclaimExpiry(t *testing.T) {
	s := objectTestStore(t, 8<<20)
	data := objectTestData(t, 128<<10)
	w, input := objectTestWork("PUBLIC-read-cpu", "PUBLIC-read-object", data)
	if _, err := s.Put(context.Background(), w, "PUBLIC-read-nonce", input); err != nil {
		t.Fatal(err)
	}
	budget, err := newIODuty(50)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.getPublicDuty(context.Background(), "PUBLIC-read-object", budget); err != nil {
		t.Fatal(err)
	}
	first := budget.active
	got, err := s.readRangeDuty(context.Background(), "PUBLIC-read-object", 31, 65536, budget)
	if err != nil || !bytes.Equal(got, data[31:31+65536]) || budget.active <= first || time.Since(budget.start)+time.Millisecond < budget.active*1000/50 {
		t.Fatal("disk/hash read did not share original debt", err, first, budget.active)
	}
	before := objectTestFiles(t, s.dir)
	w, input = objectTestWork("PUBLIC-expired-cpu", "PUBLIC-expired-object", data)
	w.Limits.CPUMilli = "1"
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	receipt, err := s.Put(ctx, w, "PUBLIC-expired-nonce", input)
	if !errors.Is(err, context.DeadlineExceeded) || receipt.ID != "" {
		t.Fatal("CPU expiry returned a receipt", receipt, err)
	}
	if _, exists := s.entries[w.Job]; exists || !reflect.DeepEqual(before, objectTestFiles(t, s.dir)) {
		t.Fatal("expired preflight consumed durable job/nonce")
	}
}

func TestObjectStoreCPUDutyStopCancelsAndDrains(t *testing.T) {
	s := objectTestStore(t, 8<<20)
	w, input := objectTestWork("PUBLIC-low-stop", "PUBLIC-low-stop-object", objectTestData(t, 512<<10))
	w.Limits.CPUMilli = "1"
	done := make(chan error, 1)
	go func() { _, e := s.Put(context.Background(), w, "PUBLIC-low-stop-nonce", input); done <- e }()
	until := time.Now().Add(time.Second)
	for {
		s.mu.Lock()
		active := s.active != nil
		s.mu.Unlock()
		if active {
			break
		}
		if time.Now().After(until) {
			t.Fatal("low CPU operation not entered")
		}
		time.Sleep(time.Millisecond)
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := s.Stop(ctx); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("Stop during low CPU returned stored completion")
		}
	case <-ctx.Done():
		t.Fatal("CPU debt wait did not cancel/drain")
	}
	if err := s.Wait(ctx); err != nil {
		t.Fatal(err)
	}
}

func objectTestDir(t *testing.T) string {
	t.Helper()
	dir, e := filepath.EvalSymlinks(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	return dir
}
func objectTestStore(t *testing.T, quota uint64) *ObjectStore {
	t.Helper()
	s, e := OpenControlledObjectStore(filepath.Join(objectTestDir(t), "managed"), quota)
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s
}
func objectTestWork(job, id string, data []byte) (Work, []byte) {
	raw, _ := json.Marshal(storeDescriptor{1, id, base64.StdEncoding.EncodeToString(data)})
	return Work{job, StoreChunkKind, "PUBLIC-fixture-issuer", Bind(raw), Limits{"1000", strconv.Itoa(MaxMemoryBytes), "4194304", "0", "5000"}, time.Now().Add(time.Hour).UTC().Format(time.RFC3339Nano)}, raw
}
func objectTestData(t *testing.T, n int) []byte {
	t.Helper()
	raw := make([]byte, n)
	if _, e := rand.Read(raw); e != nil {
		t.Fatal(e)
	}
	return raw
}
func objectTestFiles(t *testing.T, dir string) map[string]string {
	t.Helper()
	entries, e := os.ReadDir(dir)
	if e != nil {
		t.Fatal(e)
	}
	out := map[string]string{}
	for _, entry := range entries {
		raw, e := os.ReadFile(filepath.Join(dir, entry.Name()))
		if e != nil {
			t.Fatal(e)
		}
		sum := sha256.Sum256(raw)
		out[entry.Name()] = hex.EncodeToString(sum[:])
	}
	return out
}

func TestObjectStoreControlledReceiptRangesAndCold(t *testing.T) {
	s := objectTestStore(t, 8<<20)
	data := objectTestData(t, 200000)
	work, input := objectTestWork("PUBLIC-job.1", "PUBLIC-object:1", data)
	receipt, e := s.Put(context.Background(), work, "PUBLIC-nonce.1", input)
	if e != nil {
		t.Fatal(e)
	}
	if receipt.ID == "" || receipt.Job != work.Job || receipt.Object.Binding != Bind(data) || receipt.Input != work.Input || receipt.Object.Class != PublicObjectClass || receipt.Object.ReceiptID != receipt.ID {
		t.Fatal(receipt)
	}
	info, e := os.Stat(filepath.Join(s.dir, objectName(work.Job, ".data")))
	if e != nil {
		t.Fatal(e)
	}
	actual, e := objectAllocated(info)
	if e != nil || receipt.AllocatedBytes != strconv.FormatUint(actual, 10) {
		t.Fatal("physical allocation projection", receipt.AllocatedBytes, actual, e)
	}
	nonce, _ := hex.DecodeString(receipt.Challenge.Nonce)
	offset, _ := strconv.Atoi(receipt.Challenge.Offset)
	length, _ := strconv.Atoi(receipt.Challenge.Length)
	if Bind(append(nonce, data[offset:offset+length]...)) != receipt.Challenge.Binding {
		t.Fatal("independent randomized original disk sample mismatch")
	}
	before := objectTestFiles(t, s.dir)
	public, e := s.GetPublic(receipt.Object.ObjectID)
	if e != nil || public != receipt.Object {
		t.Fatal(public, e)
	}
	for _, offset := range []uint64{0, 31, 65535, uint64(len(data) - 1), uint64(len(data))} {
		chunk, e := s.ReadRange(context.Background(), public.ObjectID, offset, 65536)
		end := offset + 65536
		if end > uint64(len(data)) {
			end = uint64(len(data))
		}
		if e != nil || !bytes.Equal(chunk, data[offset:end]) {
			t.Fatal("exact bounded original bytes", offset, len(chunk), e)
		}
	}
	for _, pair := range [][2]uint64{{0, 0}, {0, 65537}, {uint64(len(data) + 1), 1}} {
		if _, e = s.ReadRange(context.Background(), public.ObjectID, pair[0], pair[1]); !errors.Is(e, ErrInvalid) {
			t.Fatal("unbounded range accepted", pair, e)
		}
	}
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	if _, e = s.ReadRange(cancelled, public.ObjectID, 0, 10); !errors.Is(e, context.Canceled) {
		t.Fatal(e)
	}
	row, e := s.Record(work.Job)
	if e != nil || row.State != "stored" || row.Receipt == nil {
		t.Fatal(row, e)
	}
	row.Receipt.ID = "mutated"
	row, e = s.Record(work.Job)
	if e != nil || row.Receipt.ID != receipt.ID {
		t.Fatal("returned record aliased original")
	}
	for _, tc := range []struct{ job, id, nonce string }{{work.Job, "PUBLIC-other", "PUBLIC-new-nonce"}, {"PUBLIC-other-job", public.ObjectID, "PUBLIC-new-nonce"}, {"PUBLIC-other-job", "PUBLIC-other", "PUBLIC-nonce.1"}} {
		w, b := objectTestWork(tc.job, tc.id, data)
		if _, e = s.Put(context.Background(), w, tc.nonce, b); !errors.Is(e, ErrConflict) {
			t.Fatal("job/object/nonce replay", tc, e)
		}
	}
	if after := objectTestFiles(t, s.dir); !reflect.DeepEqual(before, after) {
		t.Fatal("read/duplicate changed managed files")
	}
	if _, e = s.GetPublic("missing"); !errors.Is(e, ErrObjectNotFound) {
		t.Fatal(e)
	}
	if e = s.Stop(context.Background()); e != nil {
		t.Fatal(e)
	}
	if _, e = s.GetPublic(public.ObjectID); e != nil {
		t.Fatal("stop hid retained object", e)
	}
	newWork, newInput := objectTestWork("PUBLIC-after-stop", "PUBLIC-after-stop", data)
	if _, e = s.Put(context.Background(), newWork, "PUBLIC-after-stop", newInput); !errors.Is(e, ErrStopped) {
		t.Fatal(e)
	}
	if e = s.Close(); e != nil {
		t.Fatal(e)
	}
	cold, e := OpenControlledObjectStore(s.dir, 8<<20)
	if e != nil {
		t.Fatal(e)
	}
	defer cold.Close()
	before = objectTestFiles(t, s.dir)
	got, e := cold.GetPublic(public.ObjectID)
	if e != nil || got != public {
		t.Fatal("cold changed original object/receipt", got, e)
	}
	if _, e = cold.Put(context.Background(), newWork, "PUBLIC-after-stop", newInput); !errors.Is(e, ErrStopped) {
		t.Fatal("cold unsealed stopped owner", e)
	}
	if after := objectTestFiles(t, s.dir); !reflect.DeepEqual(before, after) {
		t.Fatal("cold read replayed data")
	}
	if _, e = s.GetPublic(public.ObjectID); !errors.Is(e, ErrObjectUnavailable) {
		t.Fatal("closed owner read", e)
	}
	t.Log("PUBLIC_CONTROLLED actual disk bytes + random readback + original unique receipt + persistent stop/cold read; no Root/Source/production/rewards")
}

func TestObjectStoreDescriptorAndLimitsBeforeClaim(t *testing.T) {
	s := objectTestStore(t, 8<<20)
	data := []byte("PUBLIC bytes")
	w, good := objectTestWork("PUBLIC-limits", "PUBLIC-object", data)
	before := objectTestFiles(t, s.dir)
	invalid := [][]byte{[]byte(`{"version":1,"objectId":"../private","data":"UA=="}`), []byte(`{"version":1,"objectId":"a","data":"UA==","path":"/private"}`), []byte(`{"version":1,"objectId":"a","data":"UA==","data":"UA=="}`), []byte(`{"version":1,"objectId":"a","data":"UB=="}`), []byte(`{"objectId":"a","version":1,"data":"UA=="}`), []byte(`{"version":1,"objectId":"a","data":null}`), []byte(`{"version":1,"objectId":"a","data":""}`), []byte(`{"version":2,"objectId":"a","data":"UA=="}`), bytes.Repeat([]byte("x"), maxObjectDescriptorBytes+1)}
	for _, raw := range invalid {
		changed := w
		changed.Input = Bind(raw)
		if _, e := s.Put(context.Background(), changed, "PUBLIC-nonce", raw); e == nil {
			t.Fatal("invalid descriptor accepted", string(raw[:min(len(raw), 100)]))
		}
	}
	for _, change := range []func(*Work){func(w *Work) { w.Kind = PublicBlockHistogramKind }, func(w *Work) { w.Input = Bind([]byte("other")) }, func(w *Work) { w.Limits.MemoryBytes = "1" }, func(w *Work) { w.Limits.StorageBytes = "0" }, func(w *Work) { w.Limits.EgressBytes = "1" }, func(w *Work) { w.Limits.CPUMilli = "1001" }, func(w *Work) { w.Limits.DurationMillis = "5001" }, func(w *Work) { w.ExpiresAt = time.Now().Add(-time.Hour).UTC().Format(time.RFC3339Nano) }} {
		changed := w
		change(&changed)
		if _, e := s.Put(context.Background(), changed, "PUBLIC-nonce", good); e == nil {
			t.Fatal("invalid work accepted", changed)
		}
	}
	if _, e := s.Put(context.Background(), w, "bad/private/nonce", good); e == nil {
		t.Fatal("bad nonce accepted")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, e := s.Put(ctx, w, "PUBLIC-nonce", good); !errors.Is(e, context.Canceled) {
		t.Fatal(e)
	}
	if after := objectTestFiles(t, s.dir); !reflect.DeepEqual(before, after) || len(s.entries) != 0 {
		t.Fatal("rejected input consumed job/nonce or mutated disk")
	}
}

func TestObjectStoreSerializedPhysicalReservations(t *testing.T) {
	s := objectTestStore(t, 64<<10)
	data := objectTestData(t, 24<<10)
	var wg sync.WaitGroup
	results := make(chan error, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			id := "PUBLIC-concurrent-" + strconv.Itoa(i)
			w, b := objectTestWork(id, id, data)
			_, e := s.Put(context.Background(), w, id, b)
			results <- e
		}(i)
	}
	wg.Wait()
	close(results)
	success, limited := 0, 0
	for e := range results {
		if e == nil {
			success++
		} else if errors.Is(e, ErrLimit) {
			limited++
		} else {
			t.Fatal(e)
		}
	}
	if success != 1 || limited != 1 {
		t.Fatal("reservations overbooked physical quota", success, limited)
	}
	used, e := s.allocated()
	if e != nil || used > s.quota {
		t.Fatal("actual allocated blocks exceeded quota", used, s.quota, e)
	}
	if e = s.Wait(context.Background()); e != nil {
		t.Fatal(e)
	}
}

func TestObjectStorePartialClaimColdUnknownNoReplay(t *testing.T) {
	s := objectTestStore(t, 8<<20)
	data := objectTestData(t, 4096)
	w, input := objectTestWork("PUBLIC-partial", "PUBLIC-partial-object", data)
	// A pre-existing data file forces real O_EXCL failure after the immutable
	// original claim fsync. It is not deleted or replaced by retry/recovery.
	dataPath := filepath.Join(s.dir, objectName(w.Job, ".data"))
	if e := os.WriteFile(dataPath, []byte("PUBLIC existing uncertain bytes"), 0600); e != nil {
		t.Fatal(e)
	}
	if _, e := s.Put(context.Background(), w, "PUBLIC-partial-nonce", input); !errors.Is(e, ErrObjectUnknown) {
		t.Fatal(e)
	}
	row, e := s.Record(w.Job)
	if e != nil || row.State != "unknown" || row.Receipt != nil {
		t.Fatal(row, e)
	}
	if _, e = s.GetPublic("PUBLIC-partial-object"); !errors.Is(e, ErrObjectUnknown) {
		t.Fatal("partial object became readable", e)
	}
	before := objectTestFiles(t, s.dir)
	if _, e = s.Put(context.Background(), w, "PUBLIC-partial-nonce", input); !errors.Is(e, ErrConflict) {
		t.Fatal(e)
	}
	if !reflect.DeepEqual(before, objectTestFiles(t, s.dir)) {
		t.Fatal("partial retried or cleaned")
	}
	if e = s.Close(); e != nil {
		t.Fatal(e)
	}
	cold, e := OpenControlledObjectStore(s.dir, 8<<20)
	if e != nil {
		t.Fatal(e)
	}
	defer cold.Close()
	before = objectTestFiles(t, s.dir)
	row, e = cold.Record(w.Job)
	if e != nil || row.State != "unknown" || row.Receipt != nil {
		t.Fatal("cold fabricated success", row, e)
	}
	if _, e = cold.GetPublic("PUBLIC-partial-object"); !errors.Is(e, ErrObjectUnknown) {
		t.Fatal(e)
	}
	if !reflect.DeepEqual(before, objectTestFiles(t, s.dir)) {
		t.Fatal("cold replayed uncertain write")
	}
}

func TestObjectStoreOwnershipAndTamperFailClosed(t *testing.T) {
	t.Run("path-mode-symlink-foreign-files", func(t *testing.T) {
		dir := objectTestDir(t)
		if e := os.Chmod(dir, 0755); e != nil {
			t.Fatal(e)
		}
		if _, e := OpenControlledObjectStore(dir, 8<<20); e == nil {
			t.Fatal("public directory adopted")
		}
		os.Chmod(dir, 0700)
		link := filepath.Join(objectTestDir(t), "alias")
		if e := os.Symlink(dir, link); e != nil {
			t.Fatal(e)
		}
		if _, e := OpenControlledObjectStore(link, 8<<20); e == nil {
			t.Fatal("symlink directory adopted")
		}
		if e := os.WriteFile(filepath.Join(dir, "PRIVATE-foreign"), []byte("do not adopt/delete"), 0600); e != nil {
			t.Fatal(e)
		}
		if _, e := OpenControlledObjectStore(dir, 8<<20); e == nil {
			t.Fatal("foreign managed file adopted")
		}
		if raw, e := os.ReadFile(filepath.Join(dir, "PRIVATE-foreign")); e != nil || string(raw) != "do not adopt/delete" {
			t.Fatal("foreign data changed")
		}
	})
	t.Run("live-owner-and-replacement", func(t *testing.T) {
		s := objectTestStore(t, 8<<20)
		if _, e := OpenControlledObjectStore(s.dir, 8<<20); e == nil {
			t.Fatal("second owner")
		}
		old := s.dir + "-old"
		if e := os.Rename(s.dir, old); e != nil {
			t.Fatal(e)
		}
		if e := os.Mkdir(s.dir, 0700); e != nil {
			t.Fatal(e)
		}
		if _, e := s.GetPublic("missing"); !errors.Is(e, ErrObjectUnavailable) {
			t.Fatal("changed directory inode accepted", e)
		}
		if e := s.Close(); e == nil {
			t.Fatal("changed owner close falsely clean")
		}
	})
	for _, mode := range []string{"bytes", "claim", "receipt", "symlink", "hardlink"} {
		t.Run(mode, func(t *testing.T) {
			s := objectTestStore(t, 8<<20)
			data := objectTestData(t, 4096)
			w, b := objectTestWork("PUBLIC-tamper", "PUBLIC-object", data)
			if _, e := s.Put(context.Background(), w, "PUBLIC-nonce", b); e != nil {
				t.Fatal(e)
			}
			path := filepath.Join(s.dir, objectName(w.Job, ".data"))
			switch mode {
			case "bytes":
				os.WriteFile(path, bytes.Repeat([]byte("x"), len(data)), 0600)
			case "claim":
				os.WriteFile(filepath.Join(s.dir, objectName(w.Job, ".claim.json")), []byte(`{"version":1}`), 0600)
			case "receipt":
				os.WriteFile(filepath.Join(s.dir, objectName(w.Job, ".receipt.json")), []byte(`{"id":"fake"}`), 0600)
			case "symlink":
				os.Remove(path)
				os.Symlink(filepath.Join(objectTestDir(t), "not-allowed"), path)
			case "hardlink":
				if e := os.Link(path, filepath.Join(objectTestDir(t), "external-hardlink")); e != nil {
					t.Fatal(e)
				}
			}
			if _, e := s.GetPublic("PUBLIC-object"); e == nil {
				t.Fatal("tampered managed record accepted", mode)
			}
			if _, e := s.ReadRange(context.Background(), "PUBLIC-object", 0, 1); e == nil {
				t.Fatal("tampered range returned", mode)
			}
			_ = s.Close()
			if reopened, e := OpenControlledObjectStore(s.dir, 8<<20); e == nil {
				reopened.Close()
				t.Fatal("cold tamper accepted", mode)
			}
		})
	}
}

func TestObjectStoreStopCancelsActualWriteAndDrains(t *testing.T) {
	s := objectTestStore(t, 8<<20)
	data := objectTestData(t, MaxObjectStoreDataBytes)
	w, b := objectTestWork("PUBLIC-stop-write", "PUBLIC-stop-object", data)
	finished := make(chan error, 1)
	go func() { _, e := s.Put(context.Background(), w, "PUBLIC-stop-nonce", b); finished <- e }()
	deadline := time.Now().Add(5 * time.Second)
	for {
		s.mu.Lock()
		active := s.active != nil
		s.mu.Unlock()
		if active {
			break
		}
		select {
		case e := <-finished:
			t.Fatalf("write completed before stop observation: %v", e)
		default:
		}
		if time.Now().After(deadline) {
			t.Fatal("write did not enter owned operation")
		}
		time.Sleep(time.Millisecond)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if e := s.Stop(ctx); e != nil {
		t.Fatal(e)
	}
	select {
	case e := <-finished:
		if e != nil && !errors.Is(e, ErrObjectUnknown) && !errors.Is(e, context.Canceled) {
			t.Fatal(e)
		}
	case <-ctx.Done():
		t.Fatal("stop acknowledged without actual write completion")
	}
	if e := s.Wait(ctx); e != nil {
		t.Fatal(e)
	}
	s.mu.Lock()
	active := s.active
	s.mu.Unlock()
	if active != nil {
		t.Fatal("pending write hidden")
	}
	files := objectTestFiles(t, s.dir)
	if _, e := s.Put(context.Background(), w, "PUBLIC-stop-nonce", b); !errors.Is(e, ErrStopped) {
		t.Fatal(e)
	}
	if !reflect.DeepEqual(files, objectTestFiles(t, s.dir)) {
		t.Fatal("stopped write replayed")
	}
	if raw, e := os.ReadFile(filepath.Join(s.dir, "stopped")); e != nil || !strings.Contains(string(raw), "STOPPED") {
		t.Fatal("stop not durable", e)
	}
}

func TestObjectStoreNormalCloseColdNewJobKeepsOriginalClaims(t *testing.T) {
	s := objectTestStore(t, 8<<20)
	data := []byte("PUBLIC original bytes retained across normal owner close")
	w, input := objectTestWork("PUBLIC-before-close", "PUBLIC-before-object", data)
	first, err := s.Put(context.Background(), w, "PUBLIC-before-nonce", input)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Lstat(filepath.Join(s.dir, "stopped")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("normal shutdown invented persistent revocation", err)
	}
	cold, err := OpenControlledObjectStore(s.dir, 8<<20)
	if err != nil {
		t.Fatal(err)
	}
	defer cold.Close()
	public, err := cold.GetPublic(first.Object.ObjectID)
	if err != nil || public != first.Object {
		t.Fatal(public, err)
	}
	if _, err = cold.Put(context.Background(), w, "PUBLIC-before-nonce", input); !errors.Is(err, ErrConflict) {
		t.Fatal("normal reopen replayed original job", err)
	}
	newWork, newInput := objectTestWork("PUBLIC-new-job", "PUBLIC-new-object", data)
	if _, err = cold.Put(context.Background(), newWork, "PUBLIC-before-nonce", newInput); !errors.Is(err, ErrConflict) {
		t.Fatal("cold reused original nonce", err)
	}
	second, err := cold.Put(context.Background(), newWork, "PUBLIC-new-nonce", newInput)
	if err != nil || second.ID == first.ID {
		t.Fatal("new controlled job could not use reopened owner", second, err)
	}
}
