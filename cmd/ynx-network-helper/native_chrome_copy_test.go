package main_test

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

// Original ./cmd/... CI discovery for the native chrome's Foundation-only data
// contract. No NSApplication, Window, helper, consent or real user defaults run.
func TestP09NativeChromeCopyContract(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("the native macOS chrome requires Foundation/Clang; no GUI substitute is simulated")
	}
	root, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	qa := filepath.Join(root, "apps", "network", "qa")
	directory := t.TempDir()
	binary := filepath.Join(directory, "native-chrome-contract")
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	compile := exec.CommandContext(ctx, "xcrun", "--sdk", "macosx", "clang", "-mmacosx-version-min=12.0", "-fobjc-arc", "-framework", "Foundation", filepath.Join(qa, "native_chrome_copy_test.m"), filepath.Join(qa, "native_chrome_copy.m"), "-o", binary)
	compile.Dir, compile.Env = root, os.Environ()
	if output, err := compile.CombinedOutput(); err != nil {
		t.Fatalf("Foundation native chrome compile: %v\n%s", err, output)
	}
	// Include the real launcher in its existing test translation units. Syntax
	// checks prove the direct .m import defines the catalog once; no old suite runs.
	for _, source := range []string{"launcher.m", "native_bridge_test.m", "export_bridge_test.m"} {
		check := exec.CommandContext(ctx, "xcrun", "--sdk", "macosx", "clang", "-mmacosx-version-min=12.0", "-fobjc-arc", "-Wno-deprecated-declarations", "-Wno-incompatible-pointer-types", "-fsyntax-only", filepath.Join(qa, source))
		check.Dir, check.Env = root, os.Environ()
		if output, err := check.CombinedOutput(); err != nil {
			t.Fatalf("native chrome actual %s inclusion: %v\n%s", source, err, output)
		}
	}
	dependencies, err := exec.CommandContext(ctx, "otool", "-L", binary).CombinedOutput()
	if err != nil {
		t.Fatalf("native chrome dependency inspection: %v\n%s", err, dependencies)
	}
	for _, forbidden := range []string{"AppKit.framework", "Cocoa.framework", "WebKit.framework"} {
		if strings.Contains(string(dependencies), forbidden) {
			t.Fatalf("Foundation contract unexpectedly links %s\n%s", forbidden, dependencies)
		}
	}
	run := exec.CommandContext(ctx, binary, directory)
	run.Dir, run.Env = root, os.Environ()
	output, err := run.CombinedOutput()
	if err != nil {
		t.Fatalf("Foundation native chrome contract: %v\n%s", err, output)
	}
	match := regexp.MustCompile(`(?m)^SUMMARY ([0-9]+) passed;`).FindStringSubmatch(string(output))
	count := 0
	if len(match) == 2 {
		count, _ = strconv.Atoi(match[1])
	}
	if count < 1200 {
		t.Fatalf("native chrome catalog/preference checks did not execute: %s", output)
	}
	t.Logf("%s", output)

	controller := filepath.Join(directory, "native-pairing-controller")
	buildController := exec.CommandContext(ctx, "xcrun", "--sdk", "macosx", "clang", "-mmacosx-version-min=12.0", "-fobjc-arc", "-Wno-deprecated-declarations", "-Wno-incompatible-pointer-types", "-framework", "Cocoa", "-framework", "WebKit", filepath.Join(qa, "native_pair_code_test.m"), filepath.Join(qa, "proof_profile.m"), "-o", controller)
	buildController.Dir, buildController.Env = root, os.Environ()
	if raw, err := buildController.CombinedOutput(); err != nil {
		t.Fatalf("actual launcher pairing controller compile: %v\n%s", err, raw)
	}
	callController := exec.CommandContext(ctx, controller)
	callController.Dir, callController.Env = root, os.Environ()
	raw, err := callController.CombinedOutput()
	if err != nil {
		t.Fatalf("actual launcher pairing controller: %v\n%s", err, raw)
	}
	if !strings.Contains(string(raw), "SUMMARY 16 pairing-controller cases passed;") {
		t.Fatalf("pairing controller did not execute every case: %s", raw)
	}
	t.Logf("%s", raw)

}
