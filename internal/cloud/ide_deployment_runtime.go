package cloud

import (
	"bytes"
	"context"
	"encoding/base32"
	"encoding/hex"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
)

var ideRuntimeHandle = regexp.MustCompile(`^[0-9a-f]{64}$`)
var runtimeDNS = base32.NewEncoding("abcdefghijklmnopqrstuvwxyz234567").WithPadding(base32.NoPadding)
var runtimeDomainLabel = regexp.MustCompile(`^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$`)

// Keep the 32 original bytes in the journal. Only the DNS representation
// changes: prefix plus hex would require 65 bytes in a single DNS label.
func runtimeDNSLabel(handle string) (string, error) {
	if !ideRuntimeHandle.MatchString(handle) {
		return "", ErrInvalid
	}
	raw, err := hex.DecodeString(handle)
	if err != nil {
		return "", ErrInvalid
	}
	return "h" + runtimeDNS.EncodeToString(raw), nil
}

func runtimeHandleFromLabel(label string) (string, bool) {
	// Legacy local clients can still present their journaled URL. The
	// handler checks it against the exact selected URL before forwarding.
	if len(label) == 65 && label[0] == 'h' && ideRuntimeHandle.MatchString(label[1:]) {
		return label[1:], true
	}
	if len(label) != 53 || label[0] != 'h' {
		return "", false
	}
	raw, err := runtimeDNS.DecodeString(label[1:])
	if err != nil || len(raw) != 32 || runtimeDNS.EncodeToString(raw) != label[1:] {
		return "", false
	}
	return hex.EncodeToString(raw), true
}

// Runtime access must be authorized by genuine registered project/publication
// policy. Possession of a hostname/handle, DATA hash, or journal is not a grant.
type IDEProjectRuntimeAuthority interface {
	AssertProjectRuntimeOrigin(context.Context, string) error
	AuthorizeProjectRuntime(context.Context, *http.Request, IDEDeploymentOperation, string) error
}

type IDEProjectRuntimeExecutor interface {
	ProjectRuntimeOrigin() string
	RoundTripProject(context.Context, IDEDeploymentOperation, *http.Request) (*http.Response, error)
}

func validateIDEProjectOrigin(origin, cloud string) error {
	u, err := url.Parse(origin)
	v, cloudErr := url.Parse(cloud)
	if err != nil || cloudErr != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") || net.ParseIP(u.Hostname()) != nil {
		return ErrInvalid
	}
	// Deliberately conservative cookie-site separation. Never host project HTML
	// on Cloud/Auth's origin or shared parent cookie domain. False-negative
	// admission is preferable to allowing an untrusted artifact into that site.
	tail := func(host string) string {
		parts := strings.Split(strings.ToLower(host), ".")
		if len(parts) < 2 {
			return ""
		}
		return strings.Join(parts[len(parts)-2:], ".")
	}
	if tail(u.Hostname()) == "" || tail(u.Hostname()) == tail(v.Hostname()) || len(u.Hostname())+1+53 > 253 {
		return ErrInvalid
	}
	for _, label := range strings.Split(u.Hostname(), ".") {
		if !runtimeDomainLabel.MatchString(label) {
			return ErrInvalid
		}
	}
	return nil
}

// This wraps the ORIGINAL Cloud listener. It adds no server, issuer, DNS entry,
// lease or static fallback. Without both original authority and an executor
// with an isolated registered origin it passes all traffic unchanged.
func (s *Server) WrapIDEProjectRuntime(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		d := s.ideDeployments
		if d == nil {
			next.ServeHTTP(w, r)
			return
		}
		executor, ok := d.executor.(IDEProjectRuntimeExecutor)
		if !ok || executor.ProjectRuntimeOrigin() == "" {
			next.ServeHTTP(w, r)
			return
		}
		origin := executor.ProjectRuntimeOrigin()
		base, err := url.Parse(origin)
		if err != nil {
			productReadFailure(w, 503, "IDE_RUNTIME_ORIGIN_UNAVAILABLE")
			return
		}
		host := strings.ToLower(r.Host)
		if h, _, err := net.SplitHostPort(host); err == nil {
			host = h
		}
		suffix := "." + strings.ToLower(base.Hostname())
		if !strings.HasSuffix(host, suffix) && host != strings.ToLower(base.Hostname()) {
			next.ServeHTTP(w, r)
			return
		}
		label := strings.TrimSuffix(host, suffix)
		handle, valid := runtimeHandleFromLabel(label)
		if !valid {
			http.NotFound(w, r)
			return
		}
		// Project runtime requests have no finite-GET request-child custody.
		// Refuse Auth's finite selector before any runtime Principal call.
		if isOriginalIDEFiniteAdmissionAttempt(r) {
			productReadFailure(w, 403, "IDE_RUNTIME_ACCESS_DENIED")
			return
		}
		if d.authority.AssertCurrent(r.Context()) != nil {
			productReadFailure(w, 503, "IDE_RUNTIME_CURRENT_UNAVAILABLE")
			return
		}
		op, err := d.journal.lookupRuntime(handle)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		var authority IDEProjectRuntimeAuthority
		if op.ManifestVersion == "2" {
			// Use the same exact concrete original adapter that was checked;
			// never call methods overridden by an embedding outer authority.
			authority, ok = originalIDEV2RuntimeAuthority(d)
			if !ok {
				productReadFailure(w, 503, "IDE_RUNTIME_AUTHORITY_UNAVAILABLE")
				return
			}
		} else {
			authority, ok = d.authority.(IDEProjectRuntimeAuthority)
		}
		if !ok {
			productReadFailure(w, 503, "IDE_RUNTIME_AUTHORITY_UNAVAILABLE")
			return
		}
		if op.State != "running" || op.RuntimeKind != "node-http-project" {
			productReadFailure(w, 410, "IDE_PROJECT_NOT_RUNNING")
			return
		}
		// A second label encoding must not create another origin for the
		// same running operation. Preserve its exact registered base port.
		entry, err := url.Parse(op.RuntimeURL)
		if err != nil || entry.Scheme != "https" || !strings.EqualFold(entry.Host, label+"."+base.Host) ||
			entry.User != nil || entry.Path != "/" || entry.RawQuery != "" || entry.Fragment != "" {
			http.NotFound(w, r)
			return
		}
		current := d.originalProjectRuntimeFence(r, op, origin, executor, authority)
		if current() != nil {
			productReadFailure(w, 403, "IDE_RUNTIME_ACCESS_DENIED")
			return
		}
		// The project never receives Cloud/Auth bearer, cookie, proof, approval,
		// forwarded-header identities or control-plane environment credentials.
		request := r.Clone(r.Context())
		request.RequestURI = ""
		request.Header = make(http.Header)
		request.Header.Set("X-Forwarded-Proto", "https")
		request.Header.Set("X-Forwarded-Host", r.Host)
		for _, name := range []string{"Accept", "Accept-Language", "Accept-Encoding", "Content-Type", "If-None-Match", "If-Modified-Since", "Range", "User-Agent"} {
			for _, value := range r.Header.Values(name) {
				request.Header.Add(name, value)
			}
		}
		request.Body = http.MaxBytesReader(w, r.Body, MaxUploadBytes)
		if current() != nil {
			productReadFailure(w, 403, "IDE_RUNTIME_ACCESS_DENIED")
			return
		}
		response, err := executor.RoundTripProject(r.Context(), op, request)
		if response != nil && response.Body != nil {
			defer response.Body.Close()
		}
		if err != nil || response == nil || response.Body == nil || response.StatusCode < 200 || response.StatusCode >= 600 {
			productReadFailure(w, 502, "IDE_RUNTIME_UPSTREAM_UNAVAILABLE")
			return
		}
		body, err := readIDEArtifactBounded(r.Context(), response.Body, MaxUploadBytes)
		if err != nil {
			productReadFailure(w, 502, "IDE_RUNTIME_RESPONSE_REJECTED")
			return
		}
		if current() != nil {
			productReadFailure(w, 403, "IDE_RUNTIME_ACCESS_DENIED")
			return
		}
		for _, name := range []string{"Content-Type", "Content-Encoding", "Cache-Control", "ETag", "Last-Modified", "Location", "Content-Range", "Accept-Ranges"} {
			for _, value := range response.Header.Values(name) {
				w.Header().Add(name, value)
			}
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Security-Policy", "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'")
		w.WriteHeader(response.StatusCode)
		if r.Method != http.MethodHead {
			_, _ = io.Copy(w, &ideCurrentRuntimeReader{current: current, reader: bytes.NewReader(body)})
		}
	})
}

type ideCurrentRuntimeReader struct {
	current func() error
	reader  io.Reader
}

func (r *ideCurrentRuntimeReader) Read(p []byte) (int, error) {
	if err := r.current(); err != nil {
		return 0, err
	}
	return r.reader.Read(p)
}
