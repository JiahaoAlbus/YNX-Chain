package main

import (
	"crypto/sha256"
	"fmt"
	"os"
)

// A second closed, import-free WebAssembly 1.0 module. The host initializes
// the FNV offset basis once at memory[0:4]. Each bounded run extends it over
// the next original byte range. No globals, tables, start or data segments.
func writeFNV() {
	w := []byte{0, 'a', 's', 'm', 1, 0, 0, 0}
	w = append(w, section(1, []byte{1, 0x60, 2, 0x7f, 0x7f, 0})...)
	w = append(w, section(3, []byte{1, 0})...)
	mem := []byte{1, 1}
	mem = append(mem, u32(129)...)
	mem = append(mem, u32(129)...)
	w = append(w, section(5, mem)...)
	w = append(w, section(7, []byte{2, 6, 'm', 'e', 'm', 'o', 'r', 'y', 2, 0, 3, 'r', 'u', 'n', 0, 0})...)
	b := []byte{1, 2, 0x7f}
	get := func(n byte) { b = append(b, 0x20, n) }
	con := func(n int32) { b = append(b, 0x41); b = append(b, s32(n)...) }
	trap := func() { b = append(b, 0x04, 0x40, 0x00, 0x0b) }
	get(0)
	con(4096)
	b = append(b, 0x49)
	trap()
	get(0)
	con(4096 + 4*1024*1024)
	b = append(b, 0x4b)
	trap()
	get(1)
	con(4 * 1024 * 1024)
	b = append(b, 0x4b)
	trap()
	get(1)
	con(4096 + 4*1024*1024)
	get(0)
	b = append(b, 0x6b, 0x4b)
	trap()
	con(0)
	b = append(b, 0x28, 2, 0, 0x21, 3) // acc = load32(0)
	b = append(b, 0x02, 0x40, 0x03, 0x40)
	get(2)
	get(1)
	b = append(b, 0x4f, 0x0d, 1)
	get(3)
	get(0)
	get(2)
	b = append(b, 0x6a, 0x2d, 0, 0, 0x73)
	con(16777619)
	b = append(b, 0x6c, 0x21, 3)
	get(2)
	con(1)
	b = append(b, 0x6a, 0x21, 2, 0x0c, 0, 0x0b, 0x0b)
	con(0)
	get(3)
	b = append(b, 0x36, 2, 0, 0x0b)
	code := []byte{1}
	code = append(code, u32(uint32(len(b)))...)
	code = append(code, b...)
	w = append(w, section(10, code)...)
	if err := os.WriteFile("fnv1a32.wasm", w, 0644); err != nil {
		panic(err)
	}
	fmt.Printf("%x  fnv1a32.wasm (%d bytes)\n", sha256.Sum256(w), len(w))
}
