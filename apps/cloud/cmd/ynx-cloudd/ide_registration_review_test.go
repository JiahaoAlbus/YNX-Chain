//go:build cloud_auth_v2 && cloud_http_v5 && cloud_link_finite_get

package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestV13RegistrationReview(t *testing.T) {
	dir, e := filepath.EvalSymlinks(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	if e = os.Chmod(dir, 0700); e != nil {
		t.Fatal(e)
	}
	path := filepath.Join(dir, "reference")
	check := func(exit int, args ...string) []byte {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, os.Args[0], append([]string{"-test.run=^TestIDEProtectedTransportStartup$", "--"}, args...)...)
		cmd.Env = []string{"CLOUD_TEST_PROTECTED_CHILD=1", "HOME=" + dir, "TMPDIR=" + dir, "PATH=/usr/bin:/bin"}
		cmd.Dir = dir
		msg, e := cmd.CombinedOutput()
		var status *exec.ExitError
		if !errors.As(e, &status) || status.ExitCode() != exit || strings.Contains(string(msg), dir) || strings.Contains(string(msg), "PUBLIC_SECRET") {
			t.Fatal("unexpected exit or disclosed input", e)
		}
		if _, e = os.Lstat(filepath.Join(dir, "tmp")); !errors.Is(e, os.ErrNotExist) {
			t.Fatal("created state")
		}
		return msg
	}
	const option = "-check-ide-registrations"
	check(64, option, path, "-dev-wallet")
	check(64, option, path, "-restore", dir)
	check(64, option, path, "extra")
	check(64, option+"=")
	check(64, option, path, option, path)
	check(64, "--", option, path)
	check(64, "unexpected", option+"="+path)
	check(64, "-data", option)
	check(64, "--check-ide-registrations="+path, "-dev-wallet")
	for _, data := range []string{string(publicIDESourceRaw()), "{}", `{"path":"x","path":"y","bytes":1,"sha256":"PUBLIC_SECRET"}`} {
		if e = os.WriteFile(path, []byte(data), 0600); e != nil {
			t.Fatal(e)
		}
		if !strings.Contains(string(check(78, option, path)), "INVALID_RELEASE_REFERENCE") {
			t.Fatal("invalid pin")
		}
	}
	// This PUBLIC file is deliberately incomplete. It cannot match a real release.
	release := filepath.Join(dir, "PUBLIC_SECRET")
	if e = os.WriteFile(release, []byte("{}"), 0600); e != nil {
		t.Fatal(e)
	}
	pin := fmt.Sprintf(`{"path":%q,"bytes":2,"sha256":"%x"}`, release, sha256.Sum256([]byte("{}")))
	if e = os.WriteFile(path, []byte(pin), 0600); e != nil {
		t.Fatal(e)
	}
	var r ideRegistrationReview
	if json.Unmarshal(check(78, option, path), &r) != nil || r.Status != "UNCONFIRMED" || r.AuthorityGranted || len(r.Findings) != 1 {
		t.Fatal(r)
	}
	if e = os.Chmod(path, 0644); e != nil {
		t.Fatal(e)
	}
	if reviewIDERegistrationFile(path).Status != "NOT_EVALUATED" {
		t.Fatal("accepted readable reference")
	}
	if !reflect.DeepEqual(registrationFindings(errors.New("PUBLIC_SECRET")), []string{"CHECK_INDETERMINATE"}) {
		t.Fatal("unrecognized cause")
	}
}
