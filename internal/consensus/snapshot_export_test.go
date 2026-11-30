package consensus

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"strings"
	"testing"

	abci "github.com/cometbft/cometbft/abci/types"
)

func snapshotExportFixture() *Application {
	contracts := make([]BFTContract, 256)
	bytecode := "0x" + strings.Repeat("a5", 3072)
	for i := range contracts {
		contracts[i] = BFTContract{Name: "fixture", DeployedBytecode: bytecode}
	}
	return &Application{committed: CommittedState{
		Initialized: true, Height: 5, Version: CommittedStateVersion, ChainID: 6423,
		AppHash: strings.Repeat("a", 64), Contracts: contracts,
	}}
}

func TestApplicationStateSyncExportReusesOwnedSnapshot(t *testing.T) {
	app := snapshotExportFixture()
	ctx := t.Context()
	payload, err := json.Marshal(app.committed)
	if err != nil {
		t.Fatal(err)
	}
	expectedHash := sha256.Sum256(payload)
	list := func() *abci.Snapshot {
		t.Helper()
		response, err := app.ListSnapshots(ctx, &abci.RequestListSnapshots{})
		if err != nil || len(response.Snapshots) != 1 {
			t.Fatalf("list current snapshot: %+v %v", response, err)
		}
		return response.Snapshots[0]
	}
	load := func(height uint64, chunk uint32) []byte {
		t.Helper()
		response, err := app.LoadSnapshotChunk(ctx, &abci.RequestLoadSnapshotChunk{Height: height, Format: stateSyncSnapshotFormat, Chunk: chunk})
		if err != nil {
			t.Fatal(err)
		}
		return response.Chunk
	}
	first := list()
	if first.Height != 5 || first.Chunks < 2 || !bytes.Equal(first.Hash, expectedHash[:]) {
		t.Fatalf("snapshot descriptor differs from the exported state: %+v", first)
	}
	metadata, err := decodeStateSyncSnapshotMetadata(first.Metadata)
	if err != nil || metadata.PayloadBytes != len(payload) {
		t.Fatalf("snapshot metadata differs: %+v %v", metadata, err)
	}
	for i := uint32(0); i < first.Chunks; i++ {
		start := int(i) * stateSyncSnapshotChunkSize
		end := min(start+stateSyncSnapshotChunkSize, len(payload))
		if chunk := load(first.Height, i); !bytes.Equal(chunk, payload[start:end]) {
			t.Fatalf("chunk %d changed serialized bytes", i)
		}
	}

	cached := app.snapshotExports[first.Height]
	firstMetadata := bytes.Clone(first.Metadata)
	first.Hash[0] ^= 0xff
	first.Metadata[0] ^= 0xff
	returnedChunk := load(first.Height, 0)
	returnedChunk[0] ^= 0xff
	second := list()
	if !bytes.Equal(second.Hash, expectedHash[:]) || !bytes.Equal(second.Metadata, firstMetadata) ||
		!bytes.Equal(load(second.Height, 0), payload[:stateSyncSnapshotChunkSize]) {
		t.Fatal("returned descriptor or chunk modified the retained export")
	}
	if app.snapshotExports[first.Height].snapshot != cached.snapshot {
		t.Fatal("listing the same committed height rebuilt its cached snapshot")
	}

	app.committed.Height++
	app.committed.AppHash = strings.Repeat("b", 64)
	newer := list()
	if newer.Height != 6 || bytes.Equal(newer.Hash, expectedHash[:]) || !bytes.Equal(load(5, 0), payload[:stateSyncSnapshotChunkSize]) {
		t.Fatal("listing a new committed height did not preserve the earlier cached export")
	}
}

func BenchmarkStateSyncSnapshotListing(b *testing.B) {
	for _, tc := range []struct {
		name string
		cold bool
	}{{"cached", false}, {"cold", true}} {
		b.Run(tc.name, func(b *testing.B) {
			app := snapshotExportFixture()
			ctx := b.Context()
			request := &abci.RequestListSnapshots{}
			if _, err := app.ListSnapshots(ctx, request); err != nil {
				b.Fatal(err)
			}
			b.ReportAllocs()
			for b.Loop() {
				if tc.cold {
					delete(app.snapshotExports, uint64(app.committed.Height))
				}
				response, err := app.ListSnapshots(ctx, request)
				if err != nil || len(response.Snapshots) != 1 {
					b.Fatalf("list current snapshot: %+v %v", response, err)
				}
			}
		})
	}
}
