package indexer

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strconv"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/buildinfo"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

// The original 21b algorithm is retained here as an oracle only for small
// heights, where the old per-height scan is bounded by the test input.
func originalBlocksPageSmall(db Database, limit int, after string) ([]chain.Block, string, error) {
	limit = normalizePageLimit(limit)
	if len(db.Blocks) == 0 {
		return []chain.Block{}, "", nil
	}
	start := db.LastIndexedHeight
	if _, ok := db.Blocks[strconv.FormatUint(start, 10)]; !ok {
		for key := range db.Blocks {
			if height, err := strconv.ParseUint(key, 10, 64); err == nil && height > start {
				start = height
			}
		}
	}
	if after != "" {
		position, err := strconv.ParseUint(after, 10, 64)
		if err != nil {
			return nil, "", fmt.Errorf("block cursor position is invalid")
		}
		if _, ok := db.Blocks[strconv.FormatUint(position, 10)]; !ok {
			return nil, "", fmt.Errorf("block cursor position is no longer retained")
		}
		if position == 0 {
			return []chain.Block{}, "", nil
		}
		start = position - 1
	}
	lower := db.SourceEarliestHeight
	if lower > start {
		return []chain.Block{}, "", nil
	}
	blocks := make([]chain.Block, 0, limit+1)
	for height := start; ; height-- {
		if block, ok := db.Blocks[strconv.FormatUint(height, 10)]; ok {
			blocks = append(blocks, block)
			if len(blocks) > limit {
				break
			}
		}
		if height == lower || height == 0 {
			break
		}
	}
	next := ""
	if len(blocks) > limit {
		blocks = blocks[:limit]
		next = strconv.FormatUint(blocks[len(blocks)-1].Height, 10)
	}
	for i := range blocks {
		blocks[i] = cloneBlockForRead(blocks[i])
	}
	return blocks, next, nil
}

func TestSparseBlocksMatchOriginalSmallDomain(t *testing.T) {
	r := rand.New(rand.NewSource(91235))
	for iteration := 0; iteration < 2500; iteration++ {
		db := Database{Blocks: make(map[string]chain.Block), LastIndexedHeight: uint64(r.Intn(14)), SourceEarliestHeight: uint64(r.Intn(14))}
		for n := 0; n < 12; n++ {
			if r.Intn(2) == 0 {
				db.Blocks[strconv.Itoa(n)] = chain.Block{Height: uint64(r.Intn(12)), Hash: fmt.Sprintf("block-%d", n)}
			}
		}
		if r.Intn(2) == 0 {
			db.Blocks["01"] = chain.Block{Height: 1, Hash: "noncanonical"}
		}
		if r.Intn(2) == 0 {
			db.Blocks["garbage"] = chain.Block{Height: 2, Hash: "invalid"}
		}
		if r.Intn(2) == 0 {
			db.Blocks["18446744073709551616"] = chain.Block{Height: 3, Hash: "overflow"}
		}
		limits := []int{-1, 1, 2, 5, 25, 101}
		cursors := []string{"", "0", "01", "2", "11", "12", "bogus", "18446744073709551616"}
		limit, after := limits[r.Intn(len(limits))], cursors[r.Intn(len(cursors))]
		want, wantNext, wantErr := originalBlocksPageSmall(db, limit, after)
		got, gotNext, gotErr := LatestBlocksPage(db, limit, after)
		errorText := func(err error) string {
			if err == nil {
				return ""
			}
			return err.Error()
		}
		if !reflect.DeepEqual(got, want) || gotNext != wantNext || errorText(gotErr) != errorText(wantErr) {
			t.Fatalf("case=%d limit=%d after=%q db=%+v got=%+v/%q/%v want=%+v/%q/%v", iteration, limit, after, db, got, gotNext, gotErr, want, wantNext, wantErr)
		}
	}
}

// A child process confines the old unbounded walk: it is killed at deadline,
// and cannot leave a test goroutine holding a Store read lock indefinitely.
func TestSparseBlocksPageBoundedHTTP(t *testing.T) {
	if os.Getenv("YNX_TEST_SPARSE_BLOCK_CHILD") == "1" {
		const height uint64 = 1_000_000_000_000
		hash := "synthetic-high"
		db := Database{Version: 2, ChainID: 6423, NativeSymbol: "YNXT", LastIndexedHeight: height, LastSourceHeight: height, LastBlockHash: hash, SourceEarliestHeight: 0, Blocks: map[string]chain.Block{strconv.FormatUint(height, 10): {Height: height, Hash: hash}}, Transactions: map[string]chain.Transaction{}}
		if err := validateDatabase(db); err != nil {
			t.Fatalf("fixture is not a valid checkpoint: %v", err)
		}
		store := NewStore(filepath.Join(t.TempDir(), "index.json"))
		if err := store.Save(db); err != nil {
			t.Fatal(err)
		}
		server, err := NewServerWithBuildAndCursorKey(&Indexer{store: store}, buildinfo.Info{}, bytes.Repeat([]byte("k"), 32))
		if err != nil {
			t.Fatal(err)
		}
		cursor, err := server.cursor.encode("blocks", strconv.FormatUint(height, 10))
		if err != nil {
			t.Fatal(err)
		}
		for _, tc := range []struct {
			route string
			want  int
		}{{"/blocks/latest?limit=25", 1}, {"/blocks/latest?limit=25&cursor=" + url.QueryEscape(cursor), 0}} {
			w := httptest.NewRecorder()
			server.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, tc.route, nil))
			var page struct {
				Blocks     []chain.Block `json:"blocks"`
				NextCursor string        `json:"nextCursor"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil {
				t.Fatal(err)
			}
			if w.Code != 200 || len(page.Blocks) != tc.want || page.NextCursor != "" || (tc.want == 1 && page.Blocks[0].Hash != hash) {
				t.Fatalf("route=%s status=%d page=%+v", tc.route, w.Code, page)
			}
		}
		return
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, "-test.run=^TestSparseBlocksPageBoundedHTTP$", "-test.v")
	cmd.Env = append(os.Environ(), "YNX_TEST_SPARSE_BLOCK_CHILD=1")
	output, err := cmd.CombinedOutput()
	if ctx.Err() != nil {
		t.Fatalf("sparse HTTP pagination exceeded deadline: %v; child=%s", ctx.Err(), output)
	}
	if err != nil {
		t.Fatalf("sparse child failed: %v; output=%s", err, output)
	}
}

func TestSparseBlocksFallbackMatchesOriginal(t *testing.T) {
	r := rand.New(rand.NewSource(91804))
	limits := []int{1, 2, 5, 25, 100}
	cursors := []string{"", "0", "01", "200", "999", "bogus"}
	compare := func(db Database, limit int, after string) {
		t.Helper()
		want, wantNext, wantErr := originalBlocksPageSmall(db, limit, after)
		got, gotNext, gotErr := LatestBlocksPage(db, limit, after)
		errorText := func(err error) string {
			if err == nil {
				return ""
			}
			return err.Error()
		}
		if !reflect.DeepEqual(got, want) || gotNext != wantNext || errorText(gotErr) != errorText(wantErr) {
			t.Fatalf("limit=%d after=%q db=%+v got=%+v/%q/%v want=%+v/%q/%v", limit, after, db, got, gotNext, gotErr, want, wantNext, wantErr)
		}
	}
	for i := 0; i < 400; i++ {
		db := Database{Blocks: map[string]chain.Block{}, LastIndexedHeight: uint64(r.Intn(1700)), SourceEarliestHeight: uint64(r.Intn(1700))}
		for j := 0; j < 12; j++ {
			n := r.Intn(1600)
			db.Blocks[strconv.Itoa(n)] = chain.Block{Height: uint64(r.Intn(1600)), Hash: fmt.Sprintf("block-%d", n)}
		}
		db.Blocks["001"] = chain.Block{Height: 1, Hash: "noncanonical"}
		db.Blocks["invalid"] = chain.Block{Height: 2, Hash: "invalid"}
		compare(db, limits[r.Intn(len(limits))], cursors[r.Intn(len(cursors))])
	}
	db := Database{Blocks: map[string]chain.Block{"1000": {Height: 1000, Hash: "top"}}, LastIndexedHeight: 1000}
	for n := 0; n < 200; n++ {
		h := n * 2
		db.Blocks[strconv.Itoa(h)] = chain.Block{Height: uint64(h), Hash: fmt.Sprintf("block-%d", h)}
	}
	for _, limit := range []int{1, 25, 100} {
		compare(db, limit, "")
		compare(db, limit, "1000")
	}
}
