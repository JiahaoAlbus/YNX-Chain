package main

import (
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
)

//go:generate go run ./internal/gen

// The bytes are owned, embedded at build time and never chosen by a task.
// Regeneration is reproducible from internal/gen; the digest is pinned below.
//
//go:embed histogram.wasm
var histogramWASM []byte

//go:embed fnv1a32.wasm
var fnvWASM []byte

const fnvModuleSHA256 = "b6618ed1be27928a370acad0755438cbc4abb24131da221a816d3d99368df565"

func fixedProfile(algorithm string) ([]byte, int, bool) {
	if algorithm == "byte-histogram-v1" {
		return histogramWASM, 1024, fixedModuleValid()
	}
	if algorithm == "fnv1a32-v1" {
		sum := sha256.Sum256(fnvWASM)
		return fnvWASM, 4, hex.EncodeToString(sum[:]) == fnvModuleSHA256
	}
	return nil, 0, false
}

const fixedModuleSHA256 = "72d241c74a72b5aaf49b1799150676c30b6972fc0bd2e2beaea324bc7e7c6fa6"

func fixedModuleValid() bool {
	sum := sha256.Sum256(histogramWASM)
	return hex.EncodeToString(sum[:]) == fixedModuleSHA256
}
