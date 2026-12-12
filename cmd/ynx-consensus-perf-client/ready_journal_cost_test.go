package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"testing"

	cmttypes "github.com/cometbft/cometbft/types"
)

// These fixtures exercise only the local journal encoder and writer; they do
// not create accounts, run nodes, submit transactions, or validate consensus.
func journalCostWave() []readySenderEnvelope {
	wave := make([]readySenderEnvelope, 64)
	for i := range wave {
		transaction := make([]byte, 512)
		for j := range transaction {
			transaction[j] = byte(i + j)
		}
		wave[i] = readySenderEnvelope{
			Index: i, Sender: i, Round: 1,
			Hash:        fmt.Sprintf("synthetic-<%02d>&-雪", i),
			Transaction: cmttypes.Tx(transaction),
		}
	}
	return wave
}

// Encoder provides an independent framing path for checking the original
// append's JSON escaping and newline-delimited bytes.
func journalCostOracle(wave []readySenderEnvelope) ([]byte, error) {
	var output bytes.Buffer
	encoder := json.NewEncoder(&output)
	for _, envelope := range wave {
		if err := encoder.Encode(envelope); err != nil {
			return nil, err
		}
	}
	return output.Bytes(), nil
}

type journalCostWriter struct {
	bytes         bytes.Buffer
	writes, syncs int
	writeMode     string
	syncErr       error
}

func (w *journalCostWriter) Write(p []byte) (int, error) {
	w.writes++
	switch w.writeMode {
	case "short":
		return len(p) - 1, nil
	case "error":
		return 0, io.ErrClosedPipe
	}
	return w.bytes.Write(p)
}

func (w *journalCostWriter) Sync() error  { w.syncs++; return w.syncErr }
func (w *journalCostWriter) Close() error { return nil }

func TestReadyJournalCostOriginalBytesAndBounds(t *testing.T) {
	wave := journalCostWave()
	want, err := journalCostOracle(wave)
	if err != nil {
		t.Fatal(err)
	}
	writer := &journalCostWriter{}
	journal := &readySenderJournal{file: writer}
	if err := journal.append(wave); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(writer.bytes.Bytes(), want) || writer.writes != 1 || writer.syncs != 1 || journal.records != len(wave) || journal.bytes != len(want) {
		t.Fatal("original append bytes, single write/sync, or accounting differ")
	}

	// The existing byte limit is inclusive and a rejected wave has no I/O.
	for _, test := range []struct {
		name      string
		remaining int
		wantError bool
	}{{"exact", len(want), false}, {"one-byte-short", len(want) - 1, true}} {
		t.Run(test.name, func(t *testing.T) {
			out := &journalCostWriter{}
			j := &readySenderJournal{file: out, bytes: 8<<20 - test.remaining}
			err := j.append(wave)
			if (err != nil) != test.wantError {
				t.Fatalf("append error = %v, want error %v", err, test.wantError)
			}
			if test.wantError {
				if out.writes != 0 || out.syncs != 0 || j.records != 0 || j.bytes != 8<<20-test.remaining || j.poisoned {
					t.Fatal("rejected wave performed I/O or advanced records")
				}
			} else if out.writes != 1 || out.syncs != 1 || j.bytes != 8<<20 || !bytes.Equal(out.bytes.Bytes(), want) {
				t.Fatal("exact-bound wave did not preserve original bytes")
			}
		})
	}
}

func TestReadyJournalCostPoisonOnWriteAndSync(t *testing.T) {
	wave := journalCostWave()
	for _, test := range []struct {
		name, mode       string
		syncErr, wantErr error
		wantSyncs        int
	}{{"short", "short", nil, io.ErrShortWrite, 0}, {"write", "error", nil, io.ErrClosedPipe, 0}, {"sync", "", io.ErrUnexpectedEOF, io.ErrUnexpectedEOF, 1}} {
		t.Run(test.name, func(t *testing.T) {
			writer := &journalCostWriter{writeMode: test.mode, syncErr: test.syncErr}
			journal := &readySenderJournal{file: writer}
			if err := journal.append(wave); !errors.Is(err, test.wantErr) || !journal.poisoned || journal.records != 0 || journal.bytes != 0 {
				t.Fatal("failed append did not preserve poisoned state")
			}
			if writer.writes != 1 || writer.syncs != test.wantSyncs {
				t.Fatal("unexpected original write/sync attempts")
			}
			if err := journal.append(wave); err == nil || writer.writes != 1 || writer.syncs != test.wantSyncs {
				t.Fatal("uncertain append was retried")
			}
		})
	}
}

type journalCostDiscard struct{}

func (journalCostDiscard) Write(p []byte) (int, error) { return len(p), nil }
func (journalCostDiscard) Sync() error                 { return nil }
func (journalCostDiscard) Close() error                { return nil }

// Run with a bounded benchtime. The memory case measures encoding and in-memory
// buffering; the disk case includes the original single Write and file Sync.
// Neither case measures network throughput, block commit, or finality.
func BenchmarkReadyJournalOriginalAppend(b *testing.B) {
	wave := journalCostWave()
	oracle, err := journalCostOracle(wave)
	if err != nil {
		b.Fatal(err)
	}
	b.Run("memory", func(b *testing.B) {
		journal := &readySenderJournal{file: journalCostDiscard{}}
		b.ReportAllocs()
		b.SetBytes(int64(len(oracle)))
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			journal.records, journal.bytes = 0, 0
			if err := journal.append(wave); err != nil {
				b.Fatal(err)
			}
		}
	})
	b.Run("file-write-sync", func(b *testing.B) {
		file, err := os.CreateTemp(b.TempDir(), "original-journal-*")
		if err != nil {
			b.Fatal(err)
		}
		b.Cleanup(func() {
			if err := file.Close(); err != nil && !errors.Is(err, os.ErrClosed) {
				b.Error(err)
			}
		})
		journal := &readySenderJournal{file: file}
		b.ReportAllocs()
		b.SetBytes(int64(len(oracle)))
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			b.StopTimer()
			if err := file.Truncate(0); err != nil {
				b.Fatal(err)
			}
			if _, err := file.Seek(0, io.SeekStart); err != nil {
				b.Fatal(err)
			}
			journal.records, journal.bytes = 0, 0
			b.StartTimer()
			if err := journal.append(wave); err != nil {
				b.Fatal(err)
			}
		}
	})
}
