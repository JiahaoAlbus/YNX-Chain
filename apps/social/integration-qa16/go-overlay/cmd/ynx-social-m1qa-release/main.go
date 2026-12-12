//go:build linux || darwin

// Offline Android version inspection. No network, signing, account, service or
// registration endpoint. In verify mode the original custodian must link the
// same TWO independent digest inputs as for cmd/ynx-sociald.
package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"syscall"
	"time"

	cb "github.com/JiahaoAlbus/YNX-Chain/internal/centralbrowserfamily"
)

var socialM1QAAdmittedStartupDigest string // -X main.socialM1QAAdmittedStartupDigest, no default
var errStartup = errors.New("M1QA_APPROVED_STARTUP_REQUIRED")
var errMismatch = errors.New("M1QA_STARTUP_METADATA_MISMATCH")
var errUsage = errors.New("M1QA_RELEASE_ARGUMENTS_INVALID")

// Project only the public profile fields of the *same* independently pinned
// input buffer. The whole daemon configuration is still checked at startup.
// Do not open any signer, storage, operation or other referenced files.
func profileFields(raw []byte, admitted string) (cb.SocialM1QATrustedProfileConfig, error) {
	var c, zero cb.SocialM1QATrustedProfileConfig
	sum := sha256.Sum256(raw)
	if hex.EncodeToString(sum[:]) != admitted {
		return zero, errMismatch
	}
	fields := map[string]*string{
		"rootPath": &c.RootPath, "rootDigest": &c.RootDigest,
		"profilePath": &c.ProfilePath, "profileDigest": &c.ProfileDigest,
		"expectedRegistryDigest": &c.ExpectedRegistryDigest, "expectedTargetArtifactDigest": &c.ExpectedTargetArtifactDigest,
		"expectedCertificateDigest": &c.ExpectedCertificateDigest, "expectedCallbackManifestDigest": &c.ExpectedCallbackManifestDigest,
		"expectedAssetLinksDigest": &c.ExpectedAssetLinksDigest,
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.UseNumber()
	first, err := d.Token()
	if err != nil || first != json.Delim('{') {
		return zero, errMismatch
	}
	seen := map[string]bool{}
	var otherPaths []string
	for d.More() {
		key, err := d.Token()
		k, ok := key.(string)
		if err != nil || !ok || seen[k] {
			return zero, errMismatch
		}
		seen[k] = true
		value, err := d.Token()
		if err != nil {
			return zero, errMismatch
		}
		if out, ok := fields[k]; ok {
			s, ok := value.(string)
			if !ok || s == "" {
				return zero, errMismatch
			}
			*out = s
		} else if k == "rootBytes" || k == "profileBytes" {
			n, ok := value.(json.Number)
			if !ok {
				return zero, errMismatch
			}
			count, err := n.Int64()
			if err != nil || count <= 0 || count > 16384 {
				return zero, errMismatch
			}
			if k == "rootBytes" {
				c.RootBytes = count
			} else {
				c.ProfileBytes = count
			}
		} else {
			switch v := value.(type) {
			case string:
				if filepath.IsAbs(v) {
					otherPaths = append(otherPaths, filepath.Clean(v))
				}
			case json.Number:
			default:
				return zero, errMismatch
			}
		}
	}
	end, err := d.Token()
	if err != nil || end != json.Delim('}') {
		return zero, errMismatch
	}
	if _, err = d.Token(); err != io.EOF {
		return zero, errMismatch
	}
	for _, p := range fields {
		if *p == "" {
			return zero, errMismatch
		}
	}
	if c.ProfileBytes == 0 || c.RootBytes == 0 || c.ProfilePath == c.RootPath || !filepath.IsAbs(c.ProfilePath) || !filepath.IsAbs(c.RootPath) ||
		filepath.Clean(c.ProfilePath) != c.ProfilePath || filepath.Clean(c.RootPath) != c.RootPath || c.RootPath == c.ProfilePath+".registry" {
		return zero, errMismatch
	}
	for _, path := range otherPaths {
		if path == c.ProfilePath || path == c.RootPath || path == c.ProfilePath+".registry" {
			return zero, errMismatch
		}
	}
	if _, err := cb.SocialM1QAAndroidForProfile(c); err != nil {
		return zero, errMismatch
	}
	c.Now = time.Now
	return c, nil
}

// Match ynx-sociald's public config custody and 8192-byte limit. The same
// admitted byte buffer supplies every field, even if the name changes later.
func owned(info os.FileInfo, dir bool) bool {
	if info == nil || info.Mode().Perm()&0077 != 0 {
		return false
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok || st.Uid != uint32(os.Geteuid()) {
		return false
	}
	if dir {
		return info.IsDir() && info.Mode()&os.ModeSymlink == 0
	}
	return info.Mode().IsRegular() && st.Nlink == 1
}

func readApproved(path string) (c cb.SocialM1QATrustedProfileConfig, err error) {
	pin, e := hex.DecodeString(socialM1QAAdmittedStartupDigest)
	if e != nil || len(pin) != sha256.Size || hex.EncodeToString(pin) != socialM1QAAdmittedStartupDigest ||
		!filepath.IsAbs(path) || filepath.Clean(path) != path || filepath.Dir(path) == path {
		return c, errStartup
	}
	parent, e := os.Lstat(filepath.Dir(path))
	if e != nil || !owned(parent, true) {
		return c, errStartup
	}
	fd, e := syscall.Open(path, syscall.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_CLOEXEC|syscall.O_NONBLOCK, 0)
	if e != nil {
		return c, errStartup
	}
	f := os.NewFile(uintptr(fd), "social-login-public-config")
	defer func() {
		if closeErr := f.Close(); closeErr != nil {
			err = errors.Join(err, closeErr)
		}
	}()
	held, e := f.Stat()
	named, nerr := os.Lstat(path)
	if e != nil || nerr != nil || !owned(held, false) || !owned(named, false) || !os.SameFile(held, named) || held.Size() < 1 || held.Size() > 8192 {
		return c, errStartup
	}
	raw, e := io.ReadAll(io.LimitReader(f, 8193))
	after, aerr := f.Stat()
	current, cerr := os.Lstat(path)
	next, perr := os.Lstat(filepath.Dir(path))
	if e != nil || aerr != nil || cerr != nil || perr != nil || !owned(after, false) || !owned(current, false) || !owned(next, true) ||
		!os.SameFile(held, after) || !os.SameFile(held, current) || !os.SameFile(parent, next) ||
		int64(len(raw)) != held.Size() || after.Size() != held.Size() || !held.ModTime().Equal(after.ModTime()) {
		return c, errStartup
	}
	c, err = profileFields(raw, socialM1QAAdmittedStartupDigest)
	if err == nil && (path == c.ProfilePath || path == c.ProfilePath+".registry" || path == c.RootPath) {
		return c, errMismatch
	}
	return c, err
}

func verify(path, id string, revision int64) (version cb.SocialM1QARegistrationVersion, err error) {
	c, err := readApproved(path)
	if err != nil {
		return version, err
	}
	p, err := cb.OpenSocialM1QATrustedProfile(c)
	if p != nil {
		defer func() {
			if closeErr := p.Close(); closeErr != nil {
				err = errors.Join(err, closeErr)
			}
		}()
	}
	if err != nil {
		return version, err
	}
	return p.RegistrationVersion(context.Background(), id, revision)
}

func run(args []string, out io.Writer) error {
	fs := flag.NewFlagSet("ynx-social-m1qa-release", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	mode := fs.String("mode", "verify", "candidate or verify")
	code := 14 // Keep the original unqualified candidate command byte-compatible.
	versionSpecified := false
	fs.Func("version-code", "explicit Android candidate version (inspection only)", func(s string) error {
		if versionSpecified {
			return errUsage
		}
		versionSpecified = true
		switch s {
		case "14":
			code = 14
		case "15":
			code = 15
		case "16":
			code = 16
		default:
			return errUsage
		}
		return nil
	})
	// Keep the legacy version-only contract for R3/R4. For R5 require the
	// exact artifact digest as an additional check on public inspection. This
	// argument cannot supply a server release pin or change verification.
	var apk string
	fs.Func("apk-sha256", "expected APK SHA256 (candidate only)", func(s string) error {
		if apk != "" || s == "" {
			return errUsage
		}
		apk = s
		return nil
	})
	registry := fs.String("registry-digest", "", "independent expected registry SHA256 (candidate only)")
	path := fs.String("startup", "", "approved public startup metadata (absolute path)")
	id := fs.String("registration-id", "", "expected registration ID")
	revision := fs.Int64("revision", 0, "expected exact revision")
	if fs.Parse(args) != nil || fs.NArg() != 0 {
		return errUsage
	}
	enc := json.NewEncoder(out)
	switch *mode {
	case "candidate":
		if *path != "" || *id != "" || *revision != 0 ||
			(apk != "" && !versionSpecified) || (code == 16 && apk == "") {
			return errUsage
		}
		a, err := cb.SocialM1QAAndroidCandidateForVersion(code)
		if err != nil {
			return err
		}
		if apk != "" && apk != a.TargetArtifactDigest {
			return errUsage
		}
		result := map[string]any{"android": a, "registrationVerified": false}
		if *registry != "" {
			hash, err := cb.SocialM1QAReleaseDigestForVersion(code, *registry)
			if err != nil {
				return err
			}
			result["unverifiedReleaseDigest"] = hash
		}
		return enc.Encode(result)
	case "verify":
		if versionSpecified || apk != "" || *registry != "" || *id == "" || *revision < 1 || *path == "" {
			return errUsage
		}
		version, err := verify(*path, *id, *revision)
		if err != nil {
			return err
		}
		return enc.Encode(struct {
			Binding       cb.SocialM1QARegistrationVersion `json:"binding"`
			StartupDigest string                           `json:"startupDigest"`
			Scope         string                           `json:"scope"`
		}{version, socialM1QAAdmittedStartupDigest, "OFFLINE_PROFILE_AND_REGISTRY_ONLY_NO_GRANT"})
	default:
		return errUsage
	}
}

func main() {
	if err := run(os.Args[1:], os.Stdout); err != nil {
		// Never print caller inputs, public file contents, filesystem errors or paths.
		code := "M1QA_REGISTRATION_VERIFICATION_FAILED"
		for _, e := range []error{errUsage, errStartup, errMismatch, cb.ErrSocialM1QAProfileInvalid, cb.ErrSocialM1QAProfileNotConfigured} {
			if errors.Is(err, e) {
				code = e.Error()
				break
			}
		}
		fmt.Fprintln(os.Stderr, code)
		os.Exit(1)
	}
}
