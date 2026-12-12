package main_test

import (
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestNetworkCurrent4NodeCallpointModule(t *testing.T) {
	command := exec.Command(filepath.Join(runtime.GOROOT(), "bin", "go"), "test", "-mod=readonly", "-race", "-p", "1", "./apps/network/ownednode", "-run", "^TestCurrent4(FixedHostProfile|NormalCallpoint|NormalAccountCaller)", "-count=1", "-v")
	command.Dir = "../.."
	raw, err := command.CombinedOutput()
	t.Log(string(raw))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), "--- PASS: TestCurrent4NormalAccountCallerDrainBeforeNodeStop") || !strings.Contains(string(raw), "--- PASS: TestCurrent4FixedHostProfile") || !strings.Contains(string(raw), "--- PASS: TestCurrent4NormalCallpointIsClosedWithoutObserver") {
		t.Fatal("normal caller tests not executed")
	}
}
