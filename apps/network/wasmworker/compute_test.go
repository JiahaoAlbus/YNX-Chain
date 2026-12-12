package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"hash/fnv"
	"reflect"
	"testing"
)

func TestBoundedComputeClosedProfileWASM(t *testing.T) {
	for _, input := range [][]byte{[]byte("hello"), bytes.Repeat([]byte{0, 255, 9, 17}, 4097)} {
		var out bytes.Buffer
		if err := executeProfile(context.Background(), config(t, len(input)), bytes.NewReader(input), &out, "fnv1a32-v1"); err != nil {
			t.Fatal(err)
		}
		h := fnv.New32a()
		h.Write(input)
		if out.Len() != 4 || binary.LittleEndian.Uint32(out.Bytes()) != h.Sum32() {
			t.Fatalf("WASM != independent FNV: %x %x", out.Bytes(), h.Sum32())
		}
	}
	for _, args := range [][]string{append(validArgs(1), "--algorithm", "/tmp/module"), append(validArgs(1), "--algorithm", "wasi"), append(validArgs(1), "--module", "fnv1a32-v1"), append(validArgs(1), "--algorithm", "fnv1a32-v1", "--path", "x")} {
		if _, _, err := parseProfileArgs(args); err == nil {
			t.Fatalf("open profile accepted %v", args)
		}
	}
	name, args, err := parseProfileArgs(validArgs(1))
	if err != nil || name != "byte-histogram-v1" || !reflect.DeepEqual(args, validArgs(1)) {
		t.Fatal("legacy invocation changed")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	var out bytes.Buffer
	if err := executeProfile(ctx, config(t, 1), bytes.NewReader([]byte{1}), &out, "fnv1a32-v1"); err == nil || out.Len() != 0 {
		t.Fatal("cancelled profile emitted output")
	}
	// Mutated executable-owned module bytes fail their independent pin.
	original := fnvWASM[8]
	fnvWASM[8] ^= 1
	defer func() { fnvWASM[8] = original }()
	if _, _, ok := fixedProfile("fnv1a32-v1"); ok {
		t.Fatal("mutated embedded module accepted")
	}
}
