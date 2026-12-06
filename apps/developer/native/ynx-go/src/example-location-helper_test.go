package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func examplePath(name string) string {
	return filepath.Join(os.TempDir(), "ynx-project", name)
}

func TestLocateExampleUsesGoSyntaxAndOriginalLine(t *testing.T) {
	text := "package sample\n// func ExampleValue() {}\nvar raw = `func ExampleValue() {}`\nfunc ExampleValue(\n) { println(raw)\n// Output:\n}\n"
	got := locateExample(locationRequest{Name: "ExampleValue", Files: []sourceSnapshot{{Path: examplePath("sample_test.go"), Text: text}}})
	if got.Status != "candidate" || got.Path != examplePath("sample_test.go") || got.Line != 4 {
		t.Fatalf("unexpected result: %#v", got)
	}
}

func TestLocateExampleIgnoresLineDirectives(t *testing.T) {
	text := "package sample\n//line imaginary.go:1000\nfunc ExampleValue() {\n// Output:\n}\n"
	got := locateExample(locationRequest{Name: "ExampleValue", Files: []sourceSnapshot{{Path: examplePath("sample_test.go"), Text: text}}})
	if got.Status != "candidate" || got.Path != examplePath("sample_test.go") || got.Line != 3 {
		t.Fatalf("expected physical source line, got %#v", got)
	}
}

func TestLocateExampleRequiresRunnableOutputDirective(t *testing.T) {
	path := examplePath("sample_test.go")
	for _, tc := range []struct{ text, status string }{
		{"package sample\nfunc ExampleValue() {}\n", "missing"},
		{"package sample\nfunc ExampleValue() {\n// Output:\n}\n", "candidate"},
		{"package sample\nfunc ExampleValue() {\n// Unordered output:\n// value\n}\n", "candidate"},
	} {
		got := locateExample(locationRequest{Name: "ExampleValue", Files: []sourceSnapshot{{Path: path, Text: tc.text}}})
		if got.Status != tc.status {
			t.Fatalf("expected %s, got %#v", tc.status, got)
		}
	}
}

func TestLocateExampleRejectsAmbiguousOrUnparseableSnapshots(t *testing.T) {
	source := "package sample\nfunc ExampleValue() {\n// Output:\n}\n"
	first := sourceSnapshot{Path: examplePath("first_test.go"), Text: source}
	second := sourceSnapshot{Path: examplePath("second_test.go"), Text: source}
	if got := locateExample(locationRequest{Name: "ExampleValue", Files: []sourceSnapshot{first, second}}); got.Status != "ambiguous" || got.Path != "" {
		t.Fatalf("ambiguous result: %#v", got)
	}
	second.Text = "package sample\nfunc broken("
	if got := locateExample(locationRequest{Name: "ExampleValue", Files: []sourceSnapshot{first, second}}); got.Status != "unavailable" || got.Path != "" {
		t.Fatalf("unparseable result: %#v", got)
	}
}

func TestLocateExampleDoesNotTreatMethodsOrOtherSignaturesAsExamples(t *testing.T) {
	text := "package sample\ntype T struct{}\nfunc (T) ExampleValue() {}\nfunc ExampleValue(x int) {}\n"
	got := locateExample(locationRequest{Name: "ExampleValue", Files: []sourceSnapshot{{Path: examplePath("sample_test.go"), Text: text}}})
	if got.Status != "missing" || got.Path != "" {
		t.Fatalf("unexpected result: %#v", got)
	}
}

func TestLocateExampleRejectsInvalidIdentitiesAndDuplicatePaths(t *testing.T) {
	valid := sourceSnapshot{Path: examplePath("sample_test.go"), Text: "package sample\nfunc ExampleValue() {}\n"}
	for _, request := range []locationRequest{
		{Name: "TestValue", Files: []sourceSnapshot{valid}},
		{Name: "ExampleValue/child", Files: []sourceSnapshot{valid}},
		{Name: "ExampleValue", Files: []sourceSnapshot{{Path: "relative_test.go", Text: valid.Text}}},
		{Name: "ExampleValue", Files: []sourceSnapshot{valid, valid}},
		{Name: "ExampleValue", Files: make([]sourceSnapshot, maxFiles+1)},
	} {
		if got := locateExample(request); got.Status != "unavailable" || got.Path != "" {
			t.Fatalf("invalid request returned %#v", got)
		}
	}
}

func TestReadRequestRejectsTrailingUnknownAndOversizedInput(t *testing.T) {
	for _, input := range []string{
		`{"name":"ExampleValue","files":[],"extra":true}`,
		`{"name":"ExampleValue","files":[]} {}`,
		strings.Repeat(" ", maxRequestBytes+1),
	} {
		if _, ok := readRequest(strings.NewReader(input)); ok {
			t.Fatal("invalid request was accepted")
		}
	}
	if request, ok := readRequest(strings.NewReader(`{"name":"ExampleValue","files":[]}`)); !ok || request.Name != "ExampleValue" {
		t.Fatal("valid request was rejected")
	}
}
