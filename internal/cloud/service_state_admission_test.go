package cloud

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"strings"
	"testing"
)

// Structural guard only: separate physical-drain tests remain necessary.
func TestP04ServiceStateAdmissionCoverage(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	seen := 0
	for _, path := range files {
		if strings.HasSuffix(path, "_test.go") {
			continue
		}
		file, err := parser.ParseFile(token.NewFileSet(), path, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		for _, decl := range file.Decls {
			fn, ok := decl.(*ast.FuncDecl)
			if !ok || fn.Recv == nil || !fn.Name.IsExported() || fn.Body == nil {
				continue
			}
			if len(fn.Recv.List) != 1 {
				continue
			}
			ptr, ok := fn.Recv.List[0].Type.(*ast.StarExpr)
			if !ok {
				continue
			}
			typ, ok := ptr.X.(*ast.Ident)
			if !ok || typ.Name != "Service" {
				continue
			}
			switch fn.Name.Name {
			case "RetireStateCalls", "JoinStateCalls", "RetireOwnedWorkers", "JoinOwnedWorkers", "Close":
				continue
			}
			seen++
			if len(fn.Body.List) == 0 {
				t.Errorf("%s.%s lacks admission", path, fn.Name.Name)
				continue
			}
			assign, ok := fn.Body.List[0].(*ast.AssignStmt)
			if !ok || len(assign.Rhs) != 1 {
				t.Errorf("%s.%s lacks admission", path, fn.Name.Name)
				continue
			}
			call, ok := assign.Rhs[0].(*ast.CallExpr)
			if !ok {
				t.Errorf("%s.%s lacks admission", path, fn.Name.Name)
				continue
			}
			selector, ok := call.Fun.(*ast.SelectorExpr)
			if !ok || selector.Sel.Name != "beginStateCall" {
				t.Errorf("%s.%s lacks admission", path, fn.Name.Name)
			}
		}
	}
	if seen == 0 {
		t.Fatal("no Service methods were inspected")
	}
}
