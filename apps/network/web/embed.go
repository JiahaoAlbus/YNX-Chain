// Package web embeds the independent Network PWA; it never caches helper APIs.
package web

import (
	"bytes"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
)

//go:embed index.html app.js style.css manifest.webmanifest sw.js icon.svg i18n.js overview.js governance.js shell.js native-bridge.js brand.png app-icon.png icons/*.svg icons/LICENSE.txt icons/SOURCE.json
var assets embed.FS

const bundleMarker = "null /* YNX_EMBEDDED_BUNDLE */"

type shellAsset struct {
	Path   string `json:"path"`
	Bytes  int    `json:"bytes"`
	SHA256 string `json:"sha256"`
}
type shellBundle struct {
	Version string       `json:"version"`
	Assets  []shellAsset `json:"assets"`
}

// The digest covers sorted original embedded names, sizes and content hashes,
// INCLUDING the raw worker template. It never hashes its own generated output.
// All input is the fixed compile-time embed; no HTTP query/path selects a bundle.
func newBundleAssets(source fs.FS) (*bundleAssets, error) {
	var files []shellAsset
	var shell []shellAsset
	err := fs.WalkDir(source, ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			return nil
		}
		if name == "api" || len(name) >= 4 && name[:4] == "api/" {
			return fmt.Errorf("helper API cannot enter embedded shell")
		}
		raw, err := fs.ReadFile(source, name)
		if err != nil {
			return err
		}
		sum := sha256.Sum256(raw)
		file := shellAsset{Path: name, Bytes: len(raw), SHA256: hex.EncodeToString(sum[:])}
		files = append(files, file)
		if name != "sw.js" {
			file.Path = "/" + name
			if name == "index.html" {
				file.Path = "/"
			}
			shell = append(shell, file)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	template, err := fs.ReadFile(source, "sw.js")
	if err != nil {
		return nil, err
	}
	if bytes.Count(template, []byte(bundleMarker)) != 1 {
		return nil, fmt.Errorf("embedded worker bundle marker must occur once")
	}
	if _, err = fs.Stat(source, "index.html"); err != nil {
		return nil, err
	}
	canonical, err := json.Marshal(files)
	if err != nil {
		return nil, err
	}
	version := sha256.Sum256(canonical)
	manifest := shellBundle{Version: hex.EncodeToString(version[:]), Assets: shell}
	encoded, err := json.Marshal(manifest)
	if err != nil {
		return nil, err
	}
	worker := bytes.Replace(template, []byte(bundleMarker), encoded, 1)
	return &bundleAssets{FS: source, worker: worker}, nil
}

// Preserve fs.FS/ReadFileFS/ReadDirFS/StatFS semantics for callers. Every route
// through Assets or Handler sees the SAME generated sw.js, including its size;
// exported byte slices are detached from the immutable embedded owner.
type bundleAssets struct {
	fs.FS
	worker []byte
}

func (b *bundleAssets) Open(name string) (fs.File, error) {
	if name != "sw.js" {
		file, err := b.FS.Open(name)
		if err == nil && name == "." {
			if directory, ok := file.(fs.ReadDirFile); ok {
				return &bundleDirectory{File: file, directory: directory, bundle: b}, nil
			}
		}
		return file, err
	}
	info, err := fs.Stat(b.FS, name)
	if err != nil {
		return nil, err
	}
	return &bundleFile{Reader: bytes.NewReader(b.worker), info: bundleFileInfo{info, int64(len(b.worker))}}, nil
}
func (b *bundleAssets) ReadFile(name string) ([]byte, error) {
	if name == "sw.js" {
		return bytes.Clone(b.worker), nil
	}
	return fs.ReadFile(b.FS, name)
}
func (b *bundleAssets) Stat(name string) (fs.FileInfo, error) {
	info, err := fs.Stat(b.FS, name)
	if err == nil && name == "sw.js" {
		return bundleFileInfo{info, int64(len(b.worker))}, nil
	}
	return info, err
}
func (b *bundleAssets) ReadDir(name string) ([]fs.DirEntry, error) {
	entries, err := fs.ReadDir(b.FS, name)
	if err != nil {
		return nil, err
	}
	if name == "." {
		for i, entry := range entries {
			if entry.Name() == "sw.js" {
				info, e := b.Stat("sw.js")
				if e != nil {
					return nil, e
				}
				entries[i] = fs.FileInfoToDirEntry(info)
			}
		}
	}
	return entries, nil
}

type bundleFileInfo struct {
	fs.FileInfo
	size int64
}

func (i bundleFileInfo) Size() int64 { return i.size }

type bundleFile struct {
	*bytes.Reader
	info fs.FileInfo
}

func (f *bundleFile) Stat() (fs.FileInfo, error) { return f.info, nil }
func (f *bundleFile) Close() error               { return nil }
func mustBundleAssets() *bundleAssets {
	b, err := newBundleAssets(assets)
	if err != nil {
		panic(err)
	}
	return b
}

var embedded = mustBundleAssets()
var handler = http.FileServer(http.FS(embedded))

func Handler() http.Handler { return handler }
func Assets() fs.FS         { return embedded }

// Open(".").ReadDir must agree with fs.ReadDir and Stat as well.
type bundleDirectory struct {
	fs.File
	directory fs.ReadDirFile
	bundle    *bundleAssets
}

func (d *bundleDirectory) ReadDir(n int) ([]fs.DirEntry, error) {
	entries, err := d.directory.ReadDir(n)
	for i, entry := range entries {
		if entry.Name() == "sw.js" {
			info, e := d.bundle.Stat("sw.js")
			if e != nil {
				return nil, e
			}
			entries[i] = fs.FileInfoToDirEntry(info)
		}
	}
	return entries, err
}
