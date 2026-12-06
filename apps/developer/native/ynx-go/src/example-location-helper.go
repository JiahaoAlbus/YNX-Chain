// The helper parses caller-supplied snapshots only. A candidate is not proof
// that the running test used this version; the caller must bind it to the
// original task and independently check the source snapshot before use. The
// caller must supply every possible test source or treat the result as
// unavailable; build tags and concurrent edits are not resolved here.
package main

import (
	"encoding/json"
	"go/ast"
	"go/doc"
	"go/parser"
	"go/token"
	"io"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

const maxRequestBytes = 4 << 20
const maxFiles = 128

type sourceSnapshot struct {
	Path string `json:"path"`
	Text string `json:"text"`
}

type locationRequest struct {
	Name  string           `json:"name"`
	Files []sourceSnapshot `json:"files"`
}

type locationResult struct {
	Status string `json:"status"`
	Path   string `json:"path,omitempty"`
	Line   int    `json:"line,omitempty"`
}

func locateExample(request locationRequest) locationResult {
	unavailable := locationResult{Status: "unavailable"}
	if len(request.Name) > 512 || !strings.HasPrefix(request.Name, "Example") || !token.IsIdentifier(request.Name) || len(request.Files) > maxFiles {
		return unavailable
	}
	seen := make(map[string]bool, len(request.Files))
	var found locationResult
	for _, source := range request.Files {
		if !filepath.IsAbs(source.Path) || filepath.Clean(source.Path) != source.Path || !strings.HasSuffix(source.Path, "_test.go") || strings.ContainsRune(source.Path, 0) || seen[source.Path] || !utf8.ValidString(source.Text) {
			return unavailable
		}
		seen[source.Path] = true
		files := token.NewFileSet()
		file, err := parser.ParseFile(files, source.Path, source.Text, parser.AllErrors|parser.ParseComments)
		if err != nil {
			return unavailable
		}
		runnable := false
		for _, example := range doc.Examples(file) {
			if "Example"+example.Name == request.Name && (example.Output != "" || example.EmptyOutput) {
				runnable = true
			}
		}
		if !runnable {
			continue
		}
		for _, decl := range file.Decls {
			function, ok := decl.(*ast.FuncDecl)
			if !ok || function.Recv != nil || function.Name.Name != request.Name || function.Type.TypeParams != nil || function.Type.Params.NumFields() != 0 || function.Type.Results != nil || function.Body == nil {
				continue
			}
			if found.Status != "" {
				return locationResult{Status: "ambiguous"}
			}
			found = locationResult{Status: "candidate", Path: source.Path, Line: files.PositionFor(function.Name.Pos(), false).Line}
		}
	}
	if found.Status == "" {
		return locationResult{Status: "missing"}
	}
	return found
}

func readRequest(reader io.Reader) (locationRequest, bool) {
	var request locationRequest
	data, err := io.ReadAll(io.LimitReader(reader, maxRequestBytes+1))
	if err != nil || len(data) > maxRequestBytes || !utf8.Valid(data) {
		return request, false
	}
	decoder := json.NewDecoder(strings.NewReader(string(data)))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&request) != nil || decoder.Decode(new(any)) != io.EOF {
		return request, false
	}
	return request, true
}

func main() {
	request, ok := readRequest(os.Stdin)
	result := locationResult{Status: "unavailable"}
	if ok {
		result = locateExample(request)
	}
	_ = json.NewEncoder(os.Stdout).Encode(result)
}
