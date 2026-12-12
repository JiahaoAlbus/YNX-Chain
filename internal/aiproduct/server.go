package aiproduct

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/buildinfo"
	"github.com/JiahaoAlbus/YNX-Chain/internal/productsessionv2"
)

type Config struct {
	TaskRuntime                  *PreparedOriginalTaskRuntime
	CanonicalWalletGatewayOrigin string
	GatewayURL                   string
	GatewayKey                   string
	BYOKGatewayKey               string
	ExactWalletCallback          string
	TrustURL                     string
	ProviderName                 string
	InputUSDPerMillion           float64
	OutputUSDPerMillion          float64
	ResourceUnitsPerKTokens      int64
	GenerationTimeout            time.Duration
	Build                        buildinfo.Info
	AllowLocalFixtureAuth        bool
	Logger                       *slog.Logger
}

type Server struct {
	webDAV            *PreparedTaskWebDAVRuntime
	toolEffects       originalToolEffectSource
	taskModel         *taskModelService
	taskModelAdmit    originalTaskModelAdmission
	taskPages         OriginalTaskPagesAuthority
	taskPageReads     map[*taskActivePageRead]struct{}
	taskActiveRuns    map[string]taskActiveModelRun
	taskActiveEffects map[string]*taskActiveEffectRun
	taskRuntimeOnce   sync.Once
	taskRuntimeID     string
	wallet            canonicalSessionAuthorizer
	browserSSO        *productsessionv2.BrowserSSO
	cfg               Config
	store             *Store
	client            *http.Client
	mux               *http.ServeMux
	static            fs.FS
	registry          ProductAIRegistry
	logger            *slog.Logger
	metrics           *requestMetrics
	mu                sync.Mutex
	generations       map[string]activeGeneration
	visitors          map[string][]time.Time
}

type activeGeneration struct {
	cancel         context.CancelFunc
	account        string
	conversationID string
}

func NewServer(cfg Config, store *Store, static fs.FS) (*Server, error) {
	cfg.Build = buildinfo.Normalize(cfg.Build)
	cfg.GatewayURL = strings.TrimRight(strings.TrimSpace(cfg.GatewayURL), "/")
	parsed, err := url.Parse(cfg.GatewayURL)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" || parsed.User != nil {
		return nil, errors.New("exact AI Gateway URL is required")
	}
	if len(strings.TrimSpace(cfg.GatewayKey)) < 16 {
		return nil, errors.New("server-side AI Gateway key must contain at least 16 characters")
	}
	if cfg.ExactWalletCallback == "" {
		return nil, errors.New("exact YNX Wallet callback is required")
	}
	if cfg.ProviderName == "" {
		cfg.ProviderName = "configured OpenAI-compatible provider"
	}
	if cfg.ResourceUnitsPerKTokens <= 0 {
		cfg.ResourceUnitsPerKTokens = 1
	}
	if cfg.GenerationTimeout <= 0 {
		cfg.GenerationTimeout = 45 * time.Second
	}
	registry, err := loadProductAIRegistry()
	if err != nil {
		return nil, err
	}
	s := &Server{cfg: cfg, store: store, client: &http.Client{Timeout: cfg.GenerationTimeout + 5*time.Second}, mux: http.NewServeMux(), static: static, registry: registry, logger: normalizedLogger(cfg.Logger), metrics: &requestMetrics{}, generations: map[string]activeGeneration{}, visitors: map[string][]time.Time{}}
	if cfg.CanonicalWalletGatewayOrigin != "" {
		if cfg.AllowLocalFixtureAuth {
			return nil, errors.New("canonical Wallet and fixture authentication cannot be enabled together")
		}
		s.wallet, err = productsessionv2.NewClient(cfg.CanonicalWalletGatewayOrigin, aiWalletPolicy(), nil)
		if err != nil {
			return nil, err
		}
	}
	if cfg.CanonicalWalletGatewayOrigin == "https://wallet-auth.ynxweb4.com" {
		s.browserSSO, err = productsessionv2.NewBrowserSSO("ai", cfg.CanonicalWalletGatewayOrigin, store.browserCookieKey, []string{"chat"}, nil)
		if err != nil {
			return nil, err
		}
	}
	if cfg.TaskRuntime != nil {
		if err := cfg.TaskRuntime.install(s); err != nil {
			return nil, err
		}
	}
	s.routes()
	return s, nil
}

func (s *Server) Handler() http.Handler { return securityHeaders(s.observe(s.mux)) }

func (s *Server) routes() {
	s.mux.HandleFunc("POST /api/tasks/{id}/webdav", s.authed("ai:permissions", s.handleTaskWebDAVDeliver))
	s.mux.HandleFunc("POST /api/tasks/{id}/webdav/{operationId}/query", s.authed("ai:permissions", s.handleTaskWebDAVQuery))
	s.mux.HandleFunc("GET /api/tasks/{id}/webdav/{operationId}", s.authed("ai:conversations", s.handleTaskWebDAVResult))
	s.registerBrowserSSO()
	s.mux.HandleFunc("POST /api/tasks", s.authed("ai:conversations", s.handleTaskCreate))
	s.mux.HandleFunc("GET /api/tasks", s.authed("ai:conversations", s.handleTaskList))
	s.mux.HandleFunc("POST /api/tasks/{id}/prepare", s.authed("ai:permissions", s.handleTaskPrepare))
	s.mux.HandleFunc("POST /open/v1/tasks/{id}/handoffs", s.authed("ai:permissions", s.handleTaskHandoff))
	s.mux.HandleFunc("POST /api/tasks/{id}/handoffs", s.authed("ai:permissions", s.handleTaskHandoff))
	s.mux.HandleFunc("GET /api/agents", s.authed("ai:permissions", s.handleAgentConfigurationList))
	s.mux.HandleFunc("POST /api/agents", s.authed("ai:permissions", s.handleAgentConfigurationWrite))
	s.mux.HandleFunc("PATCH /api/agents/{agentId}", s.authed("ai:permissions", s.handleAgentConfigurationWrite))
	s.mux.HandleFunc("POST /api/tasks/{id}/agent-configuration", s.authed("ai:permissions", s.handleTaskAgentConfiguration))
	s.mux.HandleFunc("GET /api/tasks/{id}", s.authed("ai:conversations", s.handleTaskProjection))
	s.mux.HandleFunc("POST /api/tasks/{id}/tool-steps", s.authed("ai:permissions", s.requestToolStep))
	s.mux.HandleFunc("POST /api/tasks/{id}/cancel", s.authed("ai:permissions", s.handleTaskCancel))
	s.mux.HandleFunc("POST /api/tasks/{id}/complete", s.authed("ai:permissions", s.handleTaskComplete))
	s.mux.HandleFunc("GET /api/tasks/{id}/tool-steps/{stepId}/result", s.authed("ai:conversations", s.handleTaskToolResult))
	s.mux.HandleFunc("POST /api/tasks/{id}/tool-steps/{stepId}/dispatch", s.authed("ai:permissions", s.handleTaskToolDispatch))
	s.mux.HandleFunc("POST /api/tasks/{id}/tool-steps/{stepId}/approve", s.authed("ai:permissions", s.handleBoundTaskStepApproval))
	s.mux.HandleFunc("POST /api/tasks/{id}/tool-steps/{stepId}/reconcile", s.authed("ai:permissions", s.handleTaskToolReconcile))
	s.mux.HandleFunc("POST /api/tasks/{id}/runs", s.authed("ai:generate", s.handleTaskModelRun))
	s.mux.HandleFunc("GET /api/tasks/{id}/runs/{runId}", s.authed("ai:conversations", s.handleTaskModelRunRead))
	s.mux.HandleFunc("GET /healthz", s.handleHealth)
	s.mux.HandleFunc("GET /readyz", s.handleReady)
	s.mux.HandleFunc("GET /metrics", s.handleMetrics)
	s.mux.HandleFunc("GET /api/meta", s.handleMeta)
	s.mux.HandleFunc("GET /api/wallet/config", s.handleWalletConfig)
	s.mux.HandleFunc("GET /api/public-status", s.handlePublicStatus)
	s.mux.HandleFunc("GET /api/product-ai-registry", s.handleProductAIRegistry)
	if s.cfg.AllowLocalFixtureAuth {
		s.mux.HandleFunc("POST /api/auth/challenges", s.handleChallenge)
		s.mux.HandleFunc("POST /api/auth/challenges/{id}/verify", s.handleVerify)
		s.mux.HandleFunc("POST /api/auth/wallet/requests", s.handleFormalWalletRequest)
		s.mux.HandleFunc("POST /api/auth/wallet/approvals", s.handleFormalWalletApproval)
		s.mux.HandleFunc("POST /api/auth/wallet/sessions", s.handleFormalWalletSession)
	}
	s.mux.HandleFunc("GET /api/auth/session", s.authed("", s.handleSessionReadback))
	s.mux.HandleFunc("POST /api/auth/revoke", s.authed("", s.handleRevoke))
	s.mux.HandleFunc("GET /api/provider", s.authed("ai:generate", s.handleProvider))
	s.mux.HandleFunc("GET /api/provider-credentials", s.authed("ai:data-control", s.handleProviderCredentials))
	s.mux.HandleFunc("GET /api/provider-catalog", s.authed("ai:data-control", s.handleProviderCatalog))
	s.mux.HandleFunc("PUT /api/provider-credentials/{provider}", s.authed("ai:data-control", s.handleSaveProviderCredential))
	s.mux.HandleFunc("DELETE /api/provider-credentials/{provider}", s.authed("ai:data-control", s.handleDeleteProviderCredential))
	s.mux.HandleFunc("GET /api/usage", s.authed("ai:data-control", s.handleUsage))
	s.mux.HandleFunc("GET /api/conversations", s.authed("ai:conversations", s.handleConversationList))
	s.mux.HandleFunc("POST /api/conversations", s.authed("ai:conversations", s.handleConversationCreate))
	s.mux.HandleFunc("GET /api/conversations/{id}", s.authed("ai:conversations", s.handleConversationGet))
	s.mux.HandleFunc("GET /api/conversations/{id}/generation-observation", s.authed("ai:conversations", s.handleGenerationObservation))
	s.mux.HandleFunc("PATCH /api/conversations/{id}", s.authed("ai:conversations", s.handleConversationPatch))
	s.mux.HandleFunc("DELETE /api/conversations/{id}", s.authed("ai:conversations", s.handleConversationDelete))
	s.mux.HandleFunc("POST /api/conversations/{id}/branch", s.authed("ai:conversations", s.handleConversationBranch))
	s.mux.HandleFunc("GET /api/conversations/{id}/attachments", s.authed("ai:attachments", s.handleAttachmentList))
	s.mux.HandleFunc("POST /api/conversations/{id}/attachments", s.authed("ai:attachments", s.handleAttachmentCreate))
	s.mux.HandleFunc("DELETE /api/conversations/{id}/attachments/{attachmentId}", s.authed("ai:attachments", s.handleAttachmentDelete))
	s.mux.HandleFunc("POST /api/conversations/{id}/generate", s.authed("ai:generate", s.handleGenerate))
	s.mux.HandleFunc("GET /api/conversations/{id}/export", s.authed("ai:data-control", s.handleExport))
	s.mux.HandleFunc("POST /api/generations/{id}/cancel", s.authed("ai:generate", s.handleCancel))
	s.mux.HandleFunc("GET /api/permissions", s.authed("ai:permissions", s.handlePermissionList))
	s.mux.HandleFunc("POST /api/permissions", s.authed("ai:permissions", s.handlePermissionCreate))
	s.mux.HandleFunc("GET /api/actions", s.authed("ai:permissions", s.handleActionList))
	s.mux.HandleFunc("POST /api/actions", s.authed("ai:permissions", s.handleActionCreate))
	s.mux.HandleFunc("POST /api/actions/{id}/review", s.authed("ai:permissions", s.handleActionReview))
	s.mux.HandleFunc("GET /api/audit", s.authed("ai:data-control", s.handleAudit))
	s.mux.HandleFunc("GET /api/privacy", s.authed("ai:data-control", s.handlePrivacyGet))
	s.mux.HandleFunc("PUT /api/privacy", s.authed("ai:data-control", s.handlePrivacyPut))
	s.mux.HandleFunc("DELETE /api/privacy/data", s.authed("ai:data-control", s.handleDataDelete))
	s.mux.HandleFunc("GET /api/appeals", s.authed("ai:data-control", s.handleAppealList))
	s.mux.HandleFunc("POST /api/appeals", s.authed("ai:data-control", s.handleAppealCreate))
	if s.static != nil {
		s.mux.HandleFunc("GET /wallet-auth/callback", s.handleWalletCallbackPage)
		s.mux.Handle("/", http.FileServer(http.FS(s.static)))
	}
}

func (s *Server) handleWalletCallbackPage(w http.ResponseWriter, r *http.Request) {
	// The SDK consumes the exact callback in the browser. Serving the shell
	// alone must not mint an AI session or reflect callback query material.
	page, err := fs.ReadFile(s.static, "index.html")
	if err != nil {
		http.Error(w, "AI callback page is unavailable", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	_, _ = w.Write(page)
}

type authedHandler func(http.ResponseWriter, *http.Request, ProductSession)

func (s *Server) authed(scope string, next authedHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		session, err := s.authenticateRequest(r, scope)
		if err != nil {
			writeSessionAuthError(w, err)
			return
		}
		if scope != "" && !hasScope(session.Scopes, scope) {
			writeError(w, http.StatusForbidden, "product session does not include the required scope")
			return
		}
		limit := 240
		if scope == "ai:generate" && r.Method == http.MethodPost {
			limit = 30
		}
		if !s.allow(session.ID, limit, time.Now().UTC()) {
			writeError(w, http.StatusTooManyRequests, "YNX AI client rate limit exceeded")
			return
		}
		next(w, r, session)
	}
}

func hasScope(scopes []string, required string) bool {
	for _, scope := range scopes {
		if scope == required {
			return true
		}
	}
	return false
}
func (s *Server) allow(key string, limit int, now time.Time) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	cutoff := now.Add(-time.Minute)
	kept := s.visitors[key][:0]
	for _, at := range s.visitors[key] {
		if at.After(cutoff) {
			kept = append(kept, at)
		}
	}
	if len(kept) >= limit {
		s.visitors[key] = kept
		return false
	}
	s.visitors[key] = append(kept, now)
	return true
}

func (s *Server) handleMeta(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"product": ProductID, "chainId": ChainID, "network": ChainNetwork, "nativeAsset": NativeAsset, "walletCallback": s.walletCallbackProjection(), "scopes": FormalScopes, "build": s.cfg.Build, "productAIRegistryVersion": s.registry.RegistryVersion, "productAIRegistryProducts": len(s.registry.Products), "integratedCentral": false, "generationLive": false, "localFixtureAuthEnabled": s.cfg.AllowLocalFixtureAuth, "authAuthority": s.authAuthorityProjection(), "truthBoundary": "provider output only appears after a successful provider-backed Gateway stream"})
}

func (s *Server) handlePublicStatus(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, s.cfg.GatewayURL+"/health", nil)
	if err == nil {
		request.Header.Set("X-YNX-AI-Key", s.cfg.GatewayKey)
	}
	status := http.StatusServiceUnavailable
	gatewayReady, providerConfigured, upstreamReachable := false, false, false
	model := ""
	detail := "AI provider status is unavailable; no substitute answer is generated."
	if err == nil {
		response, requestErr := s.client.Do(request)
		if requestErr == nil {
			defer response.Body.Close()
			var health struct {
				OK                 bool   `json:"ok"`
				ProviderConfigured bool   `json:"providerConfigured"`
				UpstreamOK         bool   `json:"upstreamOk"`
				Model              string `json:"model"`
			}
			if response.StatusCode >= 200 && response.StatusCode < 300 && json.NewDecoder(io.LimitReader(response.Body, 32<<10)).Decode(&health) == nil {
				providerConfigured, upstreamReachable, model = health.ProviderConfigured, health.UpstreamOK, strings.TrimSpace(health.Model)
				gatewayReady = health.OK && providerConfigured && upstreamReachable && model != ""
				if gatewayReady {
					status = http.StatusOK
					detail = "The Gateway and chain upstream are reachable, and a model is configured. This health check does not verify model availability, quota, or successful generation. Private generation also requires an accepted YNX Wallet product session."
				}
			}
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, status, map[string]any{
		"ok": gatewayReady, "gatewayReady": gatewayReady, "providerAvailable": false, "providerConfigured": providerConfigured,
		"upstreamReachable": upstreamReachable, "provider": s.cfg.ProviderName, "model": model,
		"quota": "not reported by provider", "walletAccess": "canonical product-session acceptance pending",
		"generationLive": false, "generationEvidenceKnown": false, "providerGenerationEvidence": "No current generation result is available from this health projection; no substitute answer", "status": detail, "asOf": time.Now().UTC().Format(time.RFC3339),
		"source": "ynx-ai-gatewayd health projection", "version": "ynx.ai.public-status.v1",
	})
}

func (s *Server) handleProductAIRegistry(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"registry": s.registry, "executionBoundary": "registry tools are advice, draft, explanation, research, simulation, or preview capabilities; no tool executes external actions", "contextBoundary": "unknown, unselected, cross-product cached, and restricted credential-bearing context is denied by default"})
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "product": ProductID, "build": s.cfg.Build, "integratedCentral": false, "generationLive": false, "status": "local product process healthy; canonical Wallet/Gateway deployment not claimed"})
}
func (s *Server) handleChallenge(w http.ResponseWriter, r *http.Request) {
	var in ChallengeInput
	if !decodeJSON(w, r, &in, 32<<10) {
		return
	}
	out, err := s.store.CreateWalletChallenge(in, s.cfg.ExactWalletCallback)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, out)
}
func (s *Server) handleVerify(w http.ResponseWriter, r *http.Request) {
	var in VerifyInput
	if !decodeJSON(w, r, &in, 32<<10) {
		return
	}
	out, err := s.store.VerifyWalletChallenge(r.PathValue("id"), in)
	if err != nil {
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, out)
}

func (s *Server) handleFormalWalletRequest(w http.ResponseWriter, r *http.Request) {
	var in FormalRequestInput
	if !decodeJSON(w, r, &in, 16<<10) {
		return
	}
	out, err := s.store.CreateFormalWalletRequest(in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, out)
}
func (s *Server) handleFormalWalletApproval(w http.ResponseWriter, r *http.Request) {
	var in FormalApprovalInput
	if !decodeJSON(w, r, &in, 64<<10) {
		return
	}
	out, err := s.store.ApproveFormalWallet(in)
	if err != nil {
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, out)
}
func (s *Server) handleFormalWalletSession(w http.ResponseWriter, r *http.Request) {
	var in FormalCompletionInput
	if !decodeJSON(w, r, &in, 64<<10) {
		return
	}
	out, err := s.store.CompleteFormalWallet(in)
	if err != nil {
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, out)
}
func (s *Server) handleSessionReadback(w http.ResponseWriter, r *http.Request, session ProductSession) {
	// This readback neither issues credentials nor extends the session lifetime.
	authority := session.AuthAuthority
	if authority == "" {
		authority = "local-fixture"
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"sessionId": session.ID, "account": session.Account, "deviceId": session.DeviceID,
		"scopes": session.Scopes, "expiresAt": session.ExpiresAt,
		"authority": authority, "integratedCentral": false,
	})
}

func (s *Server) handleRevoke(w http.ResponseWriter, r *http.Request, session ProductSession) {
	if session.AuthAuthority == "canonical-wallet-v2" {
		writeJSON(w, http.StatusConflict, map[string]any{"error": "Revoke this session through the Wallet SDK; AI does not issue a local canonical token", "code": "WALLET_REVOCATION_REQUIRED"})
		return
	}
	if err := s.store.RevokeSession(r.Header.Get("Authorization"), r.Header.Get("X-YNX-Device-ID")); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) gatewayRequest(ctx context.Context, method, path string, body any) (*http.Response, error) {
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, s.cfg.GatewayURL+path, reader)
	if err != nil {
		return nil, err
	}
	req.Header.Set("X-YNX-AI-Key", s.cfg.GatewayKey)
	if strings.HasPrefix(path, "/ai/byok/") {
		if s.cfg.BYOKGatewayKey == "" {
			return nil, errors.New("BYOK Gateway access is not configured")
		}
		target, err := url.Parse(s.cfg.GatewayURL)
		if err != nil || (target.Scheme != "https" && target.Hostname() != "127.0.0.1" && target.Hostname() != "localhost" && target.Hostname() != "::1") {
			return nil, errors.New("BYOK requires HTTPS or loopback Gateway transport")
		}
		req.Header.Set("X-YNX-AI-BYOK-Key", s.cfg.BYOKGatewayKey)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	client := *s.client
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return client.Do(req)
}

func (s *Server) providerStatus(ctx context.Context) map[string]any {
	resp, err := s.gatewayRequest(ctx, http.MethodGet, "/health", nil)
	if err != nil {
		return s.providerTruth(map[string]any{"available": false, "status": "unavailable", "error": "YNX AI Gateway is unreachable"})
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusTooManyRequests {
		return s.providerTruth(map[string]any{"available": false, "status": "rate_limited", "error": "AI provider quota reached (429)"})
	}
	var health map[string]any
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&health); err != nil {
		return s.providerTruth(map[string]any{"available": false, "status": "unavailable", "error": "YNX AI Gateway returned an invalid health response"})
	}
	available := resp.StatusCode == http.StatusOK && health["ok"] == true
	health["available"] = available
	health["status"] = map[bool]string{true: "available", false: "unavailable"}[available]
	return s.providerTruth(health)
}

func (s *Server) providerTruth(status map[string]any) map[string]any {
	status["provider"] = s.cfg.ProviderName
	status["quotaKnown"] = false
	status["quota"] = "not reported by provider"
	status["capabilitiesKnown"] = false
	status["capabilities"] = []string{}
	status["modelCatalogKnown"] = false
	status["usageMetadataKnown"] = false
	status["streamTransport"] = "product supports SSE; provider capability catalog not reported by Gateway"
	return status
}
func (s *Server) handleProvider(w http.ResponseWriter, r *http.Request, session ProductSession) {
	status := s.providerStatus(r.Context())
	code := http.StatusOK
	if status["available"] != true {
		if status["status"] == "rate_limited" {
			code = http.StatusTooManyRequests
		} else {
			code = http.StatusBadGateway
		}
	}
	writeJSON(w, code, status)
}
func (s *Server) handleUsage(w http.ResponseWriter, r *http.Request, session ProductSession) {
	writeJSON(w, http.StatusOK, map[string]any{"usage": s.store.Usage(session.Account), "quotaKnown": false, "quota": "not reported by provider", "warning": "Token, resource, and money values are estimates because the current Gateway does not return provider usage metadata."})
}

func (s *Server) handleConversationList(w http.ResponseWriter, r *http.Request, session ProductSession) {
	archived, _ := strconv.ParseBool(r.URL.Query().Get("archived"))
	conversations, err := s.store.SearchConversations(session.Account, r.URL.Query().Get("q"), archived)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"conversations": conversations})
}

func (s *Server) handleConversationBranch(w http.ResponseWriter, r *http.Request, session ProductSession) {
	var in struct {
		ThroughMessageID string `json:"throughMessageId"`
		Title            string `json:"title"`
	}
	if !decodeJSON(w, r, &in, 8<<10) {
		return
	}
	branch, err := s.store.BranchConversation(session.Account, r.PathValue("id"), boundedText(in.ThroughMessageID, 120), in.Title)
	if err != nil {
		var persistence *branchPersistenceError
		if errors.As(err, &persistence) {
			// After rename a branch may be visible despite an error. Do not
			// present the failure as invalid input or expose filesystem details.
			writeError(w, http.StatusServiceUnavailable, "branch creation outcome is unconfirmed")
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, branch)
}
func (s *Server) handleConversationCreate(w http.ResponseWriter, r *http.Request, session ProductSession) {
	var in struct {
		Title string `json:"title"`
	}
	if !decodeJSON(w, r, &in, 8<<10) {
		return
	}
	c, err := s.store.CreateConversation(session.Account, in.Title)
	if err != nil {
		var persistence *conversationCreatePersistenceError
		if errors.As(err, &persistence) {
			writeError(w, http.StatusServiceUnavailable, "conversation creation outcome is unconfirmed")
			return
		}
		writeError(w, http.StatusInternalServerError, "conversation could not be created")
		return
	}
	writeJSON(w, http.StatusCreated, c)
}
func (s *Server) handleConversationGet(w http.ResponseWriter, r *http.Request, session ProductSession) {
	c, messages, err := s.store.Conversation(session.Account, r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, "conversation not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"conversation": c, "messages": messages})
}
func (s *Server) handleConversationPatch(w http.ResponseWriter, r *http.Request, session ProductSession) {
	var in struct {
		Title    *string `json:"title"`
		Archived *bool   `json:"archived"`
	}
	if !decodeJSON(w, r, &in, 8<<10) {
		return
	}
	id := r.PathValue("id")
	var c Conversation
	var err error
	if in.Title != nil {
		c, err = s.store.RenameConversation(session.Account, id, *in.Title)
	} else if in.Archived != nil {
		c, err = s.store.ArchiveConversation(session.Account, id, *in.Archived)
	} else {
		err = errors.New("title or archived is required")
	}
	if err != nil {
		var persistence *conversationUpdatePersistenceError
		if errors.As(err, &persistence) {
			writeError(w, http.StatusServiceUnavailable, "conversation update outcome is unconfirmed")
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, c)
}
func (s *Server) handleConversationDelete(w http.ResponseWriter, r *http.Request, session ProductSession) {
	if r.URL.Query().Get("confirm") != "delete" {
		writeError(w, http.StatusBadRequest, "confirm=delete is required")
		return
	}
	if err := s.store.DeleteConversation(session.Account, r.PathValue("id")); err != nil {
		if errors.Is(err, errTaskEffectUnresolved) {
			writeError(w, http.StatusConflict, "conversation has unconfirmed task operations; recover them before deletion")
			return
		}
		var persistence *conversationDeletePersistenceError
		if errors.As(err, &persistence) {
			writeError(w, http.StatusServiceUnavailable, "conversation deletion outcome is unconfirmed")
			return
		}
		writeError(w, http.StatusNotFound, "conversation not found")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleAttachmentList(w http.ResponseWriter, r *http.Request, session ProductSession) {
	attachments, err := s.store.Attachments(session.Account, r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, "conversation not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"attachments": attachments})
}

func (s *Server) handleAttachmentCreate(w http.ResponseWriter, r *http.Request, session ProductSession) {
	var in struct {
		Name          string `json:"name"`
		MIMEType      string `json:"mimeType"`
		ContentBase64 string `json:"contentBase64"`
		TaskID        string `json:"taskId,omitempty"`
		RunID         string `json:"runId,omitempty"`
	}
	if !decodeJSON(w, r, &in, 384<<10) {
		return
	}
	if in.TaskID != "" || in.RunID != "" {
		if !toolOperationID.MatchString(in.TaskID) || !toolOperationID.MatchString(in.RunID) || in.ContentBase64 != "" || in.Name != "" || in.MIMEType != "" {
			writeError(w, http.StatusBadRequest, "report requires only original taskId and runId")
			return
		}
		a, err := s.store.AddTaskModelReportAttachment(session, r.PathValue("id"), in.TaskID, in.RunID)
		if err != nil {
			var persistence *attachmentPersistenceError
			if errors.As(err, &persistence) {
				writeError(w, http.StatusServiceUnavailable, "attachment creation outcome is unconfirmed")
				return
			}
			writeError(w, http.StatusConflict, "current verified original report required")
			return
		}
		writeJSON(w, http.StatusCreated, a)
		return
	}
	data, err := base64.RawStdEncoding.DecodeString(in.ContentBase64)
	if err != nil {
		writeError(w, http.StatusBadRequest, "attachment contentBase64 is invalid")
		return
	}
	a, err := s.store.AddAttachment(session.Account, r.PathValue("id"), in.Name, in.MIMEType, data)
	if err != nil {
		var persistence *attachmentPersistenceError
		if errors.As(err, &persistence) {
			writeError(w, http.StatusServiceUnavailable, "attachment creation outcome is unconfirmed")
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, a)
}

func (s *Server) handleAttachmentDelete(w http.ResponseWriter, r *http.Request, session ProductSession) {
	if err := s.store.DeleteAttachment(session.Account, r.PathValue("id"), r.PathValue("attachmentId")); err != nil {
		var persistence *attachmentPersistenceError
		if errors.As(err, &persistence) {
			writeError(w, http.StatusServiceUnavailable, "attachment deletion outcome is unconfirmed")
			return
		}
		writeError(w, http.StatusNotFound, "attachment not found")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type generationInput struct {
	GenerationID       string                    `json:"generationId"`
	Prompt             string                    `json:"prompt"`
	Provider           string                    `json:"provider"`
	Model              string                    `json:"model"`
	IncludedContext    []string                  `json:"includedContext"`
	ExcludedContext    []string                  `json:"excludedContext"`
	ProductContexts    []ProductContextSelection `json:"productContexts,omitempty"`
	RetryOf            string                    `json:"retryOf"`
	OutputLanguage     string                    `json:"outputLanguage"`
	AttachmentIDs      []string                  `json:"attachmentIds,omitempty"`
	CredentialProvider string                    `json:"credentialProvider,omitempty"`
	ContinueFrom       string                    `json:"continueFrom,omitempty"`
}

// Go's JSON decoder accepts repeated fields, including case-insensitive and
// escaped spellings. A generation request must have only one interpretation
// before its original operation ID and inputs are recorded.
func (in *generationInput) UnmarshalJSON(raw []byte) error {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	start, err := decoder.Token()
	if err != nil || start != json.Delim('{') {
		return errors.New("generation request must be an object")
	}
	var names []string
	for decoder.More() {
		if len(names) >= 64 {
			return errors.New("too many generation request fields")
		}
		token, err := decoder.Token()
		if err != nil {
			return err
		}
		name, ok := token.(string)
		if !ok {
			return errors.New("invalid generation request field")
		}
		for _, previous := range names {
			if strings.EqualFold(previous, name) {
				return errors.New("duplicate generation request field")
			}
		}
		names = append(names, name)
		var value json.RawMessage
		if err := decoder.Decode(&value); err != nil {
			return err
		}
	}
	if _, err := decoder.Token(); err != nil {
		return err
	}
	type plainGenerationInput generationInput
	strict := json.NewDecoder(bytes.NewReader(raw))
	strict.DisallowUnknownFields()
	return strict.Decode((*plainGenerationInput)(in))
}

func (s *Server) handleGenerate(w http.ResponseWriter, r *http.Request, session ProductSession) {
	conversationID := r.PathValue("id")
	var in generationInput
	if !decodeJSON(w, r, &in, 64<<10) {
		return
	}
	// The client must retain this exact locator for read-only recovery. Never
	// silently trim or truncate it into a different operation identifier.
	if in.GenerationID == "" || strings.TrimSpace(in.GenerationID) != in.GenerationID || len([]rune(in.GenerationID)) > 100 {
		writeError(w, http.StatusBadRequest, "one exact generationId is required")
		return
	}
	in.Prompt = strings.TrimSpace(in.Prompt)
	in.ContinueFrom = boundedText(in.ContinueFrom, 120)
	if in.Prompt == "" && in.ContinueFrom != "" {
		_, messages, err := s.store.Conversation(session.Account, r.PathValue("id"))
		if err == nil {
			for _, message := range messages {
				if message.ID == in.ContinueFrom && message.Role == "assistant" && message.Status == "complete" {
					in.Prompt = "Continue the previous response without repeating it."
					break
				}
			}
		}
	}
	if in.GenerationID == "" || in.Prompt == "" {
		writeError(w, http.StatusBadRequest, "generationId and prompt are required")
		return
	}
	if len([]rune(in.Prompt)) > 8000 {
		writeError(w, http.StatusRequestEntityTooLarge, "prompt exceeds the 8000-character product limit")
		return
	}
	if in.OutputLanguage == "" {
		in.OutputLanguage = "en"
	}
	if !supportedOutputLanguage(in.OutputLanguage) {
		writeError(w, http.StatusBadRequest, "unsupported AI output language")
		return
	}
	if _, _, err := s.store.Conversation(session.Account, conversationID); err != nil {
		writeError(w, http.StatusNotFound, "conversation not found")
		return
	}
	if s.store.GenerationRecorded(session.Account, in.GenerationID) {
		writeError(w, http.StatusConflict, "original generation is already recorded; query its existing conversation")
		return
	}
	policy := s.store.Policy(session.Account)
	if err := validateContext(policy, in.IncludedContext, in.ExcludedContext); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	resolvedProductContexts, err := s.validateProductContextSelections(session, conversationID, in.IncludedContext, in.ProductContexts, time.Now().UTC())
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if len(cleanList(in.AttachmentIDs)) > 0 && !listContains(cleanList(in.IncludedContext), "selected_files") {
		writeError(w, http.StatusBadRequest, "attachmentIds require selected_files in includedContext")
		return
	}
	attachments, err := s.store.AttachmentContexts(session.Account, conversationID, in.AttachmentIDs)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	status := map[string]any{}
	providerName := s.cfg.ProviderName
	var selectedCredential ProviderCredentialMetadata
	var selectedKey string
	if in.CredentialProvider != "" {
		var err error
		selectedCredential, selectedKey, err = s.store.providerCredential(session.Account, in.CredentialProvider)
		if err != nil {
			writeError(w, http.StatusBadRequest, "selected provider credential is unavailable")
			return
		}
		if s.cfg.BYOKGatewayKey == "" {
			writeError(w, http.StatusServiceUnavailable, "BYOK Gateway is not configured")
			return
		}
		status["available"], status["model"] = true, selectedCredential.Model
		providerName = "BYOK: " + selectedCredential.Provider
	} else {
		status = s.providerStatus(r.Context())
	}
	if status["available"] != true {
		if status["status"] == "rate_limited" {
			writeError(w, http.StatusTooManyRequests, "AI provider quota reached (429); no substitute answer was generated")
		} else {
			writeError(w, http.StatusBadGateway, "AI provider is unavailable; no substitute answer was generated")
		}
		return
	}
	model, _ := status["model"].(string)
	if in.Model != "" && in.Model != model {
		writeError(w, http.StatusBadRequest, "requested model is not the model configured by the YNX AI Gateway")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.GenerationTimeout)
	s.mu.Lock()
	if _, exists := s.generations[in.GenerationID]; exists {
		s.mu.Unlock()
		cancel()
		writeError(w, http.StatusConflict, "generationId is already active")
		return
	}
	s.generations[in.GenerationID] = activeGeneration{cancel: cancel, account: session.Account, conversationID: conversationID}
	s.mu.Unlock()
	defer func() { cancel(); s.mu.Lock(); delete(s.generations, in.GenerationID); s.mu.Unlock() }()
	user := Message{Role: "user", Content: in.Prompt, Status: "complete", GenerationID: in.GenerationID, IncludedContext: cleanList(in.IncludedContext), ExcludedContext: cleanList(in.ExcludedContext), RetryOf: in.RetryOf}
	savedUser, err := s.store.AddMessage(session.Account, conversationID, user)
	if err != nil {
		if errors.Is(err, errGenerationAlreadyRecorded) {
			writeError(w, http.StatusConflict, "original generation is already recorded; query its existing conversation")
			return
		}
		writeError(w, http.StatusServiceUnavailable, "message persistence outcome is unconfirmed; generation was not started")
		return
	}
	payload := map[string]any{"session": conversationID, "prompt": in.Prompt, "outputLanguage": in.OutputLanguage, "includedContext": cleanList(in.IncludedContext), "excludedContext": cleanList(in.ExcludedContext), "attachments": attachments, "productContexts": resolvedProductContexts, "continueFrom": in.ContinueFrom}
	if len(resolvedProductContexts) > 0 {
		payload["accountHash"] = hashProductAccount(session.Account, conversationID)
	}
	gatewayPath := "/ai/stream"
	if in.CredentialProvider != "" {
		gatewayPath = "/ai/byok/stream"
		payload["providerSelection"] = map[string]string{"provider": selectedCredential.Provider, "model": selectedCredential.Model, "apiKey": selectedKey}
	}
	resp, err := s.gatewayRequest(ctx, http.MethodPost, gatewayPath, payload)
	delete(payload, "providerSelection")
	selectedKey = ""
	if err != nil {
		s.streamFailure(w, "timeout_or_gateway_unavailable", in.GenerationID)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		if resp.StatusCode == http.StatusTooManyRequests {
			s.streamFailure(w, "provider_rate_limited_429", in.GenerationID)
			return
		}
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<10))
		message := "AI provider is unavailable; no substitute answer was generated"
		if len(raw) > 0 {
			message += " (Gateway request failed)"
		}
		s.streamFailure(w, message, in.GenerationID)
		return
	}
	requestIDs := resp.Header.Values("X-Request-ID")
	if len(requestIDs) > 1 || (len(requestIDs) == 1 && (requestIDs[0] == "" || requestIDs[0] != strings.TrimSpace(requestIDs[0]) || len(requestIDs[0]) > 160 || strings.Contains(requestIDs[0], ","))) {
		s.streamFailure(w, "gateway response request identifier is ambiguous", in.GenerationID)
		return
	}
	var gatewayRequestID string
	if len(requestIDs) == 1 {
		gatewayRequestID = requestIDs[0]
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache, no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}
	writeSSE(w, "metadata", map[string]any{"generationId": in.GenerationID, "provider": providerName, "model": model, "actualUsageReported": false})
	flusher.Flush()
	answer := strings.Builder{}
	stream, streamErr := consumeProviderSSE(resp.Body, conversationID, gatewayRequestID, func(text string) {
		answer.WriteString(text)
		writeSSE(w, "token", map[string]string{"text": text})
		flusher.Flush()
	})
	if streamErr != nil || ctx.Err() != nil {
		s.streamFailureAfterStart(w, flusher, "Generation interrupted; the original outcome is unconfirmed and no completion was claimed.", in.GenerationID)
		return
	}
	if strings.TrimSpace(answer.String()) == "" {
		s.streamFailureAfterStart(w, flusher, "Provider returned no content; no substitute answer was generated.", in.GenerationID)
		return
	}
	cost := s.estimateCost(in.Prompt, answer.String())
	assistant := Message{Role: "assistant", Content: answer.String(), Status: "complete", Provider: providerName, Model: model, RequestID: stream.RequestID, GenerationID: in.GenerationID, RetryOf: in.RetryOf, InputMessageID: savedUser.ID, IncludedContext: cleanList(in.IncludedContext), ExcludedContext: cleanList(in.ExcludedContext), Cost: cost}
	saved, err := s.store.AddMessage(session.Account, conversationID, assistant)
	if err != nil {
		writeSSE(w, "error", map[string]any{"generationId": in.GenerationID, "error": "Response arrived but encrypted persistence could not be confirmed.", "retryable": false})
		flusher.Flush()
		return
	}
	writeSSE(w, "done", map[string]any{"generationId": in.GenerationID, "messageId": saved.ID, "cost": cost})
	flusher.Flush()
}

type providerStreamResult struct {
	RequestID string
}

func consumeProviderSSE(reader io.Reader, expectedSession, expectedRequestID string, onToken func(string)) (providerStreamResult, error) {
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 4096), 1<<20)
	event := ""
	data := []string{}
	terminal := false
	result := providerStreamResult{}
	deliver := func() error {
		if event == "" && len(data) == 0 {
			return nil
		}
		if terminal {
			return errors.New("provider stream contained data after terminal event")
		}
		joined := strings.Join(data, "\n")
		switch event {
		case "metadata":
			if result.RequestID != "" {
				return errors.New("provider stream repeated metadata")
			}
			var meta struct {
				RequestID string          `json:"requestId"`
				SessionID json.RawMessage `json:"sessionId"`
			}
			if json.Unmarshal([]byte(joined), &meta) != nil || strings.TrimSpace(meta.RequestID) == "" {
				return errors.New("provider stream metadata is invalid")
			}
			if expectedRequestID != "" && meta.RequestID != expectedRequestID {
				return errors.New("provider stream request does not match gateway response")
			}
			if meta.SessionID != nil {
				var sessionID string
				if json.Unmarshal(meta.SessionID, &sessionID) != nil || sessionID == "" || sessionID != expectedSession {
					return errors.New("provider stream session does not match request")
				}
			}
			result.RequestID = boundedText(meta.RequestID, 160)
		case "token":
			if result.RequestID == "" {
				return errors.New("provider stream token precedes metadata")
			}
			var token struct {
				Text string `json:"text"`
			}
			if json.Unmarshal([]byte(joined), &token) != nil || token.Text == "" {
				return errors.New("provider stream token is invalid")
			}
			onToken(token.Text)
		case "done":
			if joined != "" {
				var value any
				if json.Unmarshal([]byte(joined), &value) != nil {
					return errors.New("provider stream terminal event is invalid")
				}
				object, ok := value.(map[string]any)
				if !ok {
					return errors.New("provider stream terminal event is invalid")
				}
				if rawID, exists := object["requestId"]; exists {
					id, ok := rawID.(string)
					if !ok || id == "" || id != result.RequestID {
						return errors.New("provider stream terminal request does not match metadata")
					}
				}
			}
			terminal = true
		case "error":
			return errors.New("provider stream returned an error event")
		default:
			return errors.New("provider stream event is unsupported")
		}
		return nil
	}
	for scanner.Scan() {
		line := strings.TrimSuffix(scanner.Text(), "\r")
		if line == "" {
			if err := deliver(); err != nil {
				return providerStreamResult{}, err
			}
			event, data = "", data[:0]
			continue
		}
		if strings.HasPrefix(line, ":") {
			continue
		}
		if strings.HasPrefix(line, "event:") {
			event = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
			continue
		}
		if strings.HasPrefix(line, "data:") {
			data = append(data, strings.TrimSpace(strings.TrimPrefix(line, "data:")))
		}
	}
	if err := scanner.Err(); err != nil {
		return providerStreamResult{}, err
	}
	if event != "" || len(data) != 0 {
		if err := deliver(); err != nil {
			return providerStreamResult{}, err
		}
	}
	if !terminal || result.RequestID == "" {
		return providerStreamResult{}, errors.New("provider stream ended without metadata and done")
	}
	return result, nil
}

func (s *Server) streamFailure(w http.ResponseWriter, message, generationID string) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	writeSSE(w, "error", map[string]any{"generationId": generationID, "error": message, "retryable": false})
}
func (s *Server) streamFailureAfterStart(w http.ResponseWriter, flusher http.Flusher, message, generationID string) {
	writeSSE(w, "error", map[string]any{"generationId": generationID, "error": message, "retryable": false})
	flusher.Flush()
}
func writeSSE(w io.Writer, event string, value any) {
	raw, _ := json.Marshal(value)
	_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, raw)
}

func (s *Server) estimateCost(prompt, answer string) Cost {
	input := int64((len([]rune(prompt)) + 3) / 4)
	output := int64((len([]rune(answer)) + 3) / 4)
	tokens := input + output
	moneyKnown := s.cfg.InputUSDPerMillion > 0 || s.cfg.OutputUSDPerMillion > 0
	money := float64(input)*s.cfg.InputUSDPerMillion/1_000_000 + float64(output)*s.cfg.OutputUSDPerMillion/1_000_000
	units := (tokens*s.cfg.ResourceUnitsPerKTokens + 999) / 1000
	return Cost{InputTokensEstimate: input, OutputTokensEstimate: output, ResourceUnits: units, MoneyUSD: money, MoneyKnown: moneyKnown, ActualUsageReported: false, Basis: "character-based estimate; Gateway/provider usage metadata unavailable"}
}
func (s *Server) handleCancel(w http.ResponseWriter, r *http.Request, session ProductSession) {
	s.mu.Lock()
	generation, ok := s.generations[r.PathValue("id")]
	s.mu.Unlock()
	if !ok || generation.account != session.Account {
		writeError(w, http.StatusNotFound, "generation is not active")
		return
	}
	generation.cancel()
	writeJSON(w, http.StatusAccepted, map[string]any{"status": "cancelling", "generationId": r.PathValue("id")})
}
func (s *Server) handleExport(w http.ResponseWriter, r *http.Request, session ProductSession) {
	c, messages, err := s.store.Conversation(session.Account, r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, "conversation not found")
		return
	}
	if r.URL.Query().Get("format") == "text" {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Content-Disposition", "attachment; filename=ynx-ai-conversation.txt")
		_, _ = fmt.Fprintf(w, "%s\n\n", c.Title)
		for _, m := range messages {
			_, _ = fmt.Fprintf(w, "[%s] %s\n\n", m.Role, m.Content)
		}
		return
	}
	w.Header().Set("Content-Disposition", "attachment; filename=ynx-ai-conversation.json")
	writeJSON(w, http.StatusOK, map[string]any{"conversation": c, "messages": messages, "exportedAt": time.Now().UTC(), "privacyNotice": "Export contains decrypted conversation content selected by the signed-in user."})
}

func (s *Server) handlePermissionCreate(w http.ResponseWriter, r *http.Request, session ProductSession) {
	var in struct {
		ConversationID string `json:"conversationId"`
		Scope          string `json:"scope"`
		Purpose        string `json:"purpose"`
		ExpiryHours    int64  `json:"expiryHours"`
	}
	if !decodeJSON(w, r, &in, 16<<10) {
		return
	}
	if in.ExpiryHours < 1 || in.ExpiryHours > 24 || boundedText(in.Scope, 80) == "" || boundedText(in.Purpose, 240) == "" {
		writeError(w, http.StatusBadRequest, "bounded scope, purpose, and 1-24 hour expiry are required")
		return
	}
	payload := map[string]any{"sessionId": in.ConversationID, "requester": session.Account, "scope": in.Scope, "purpose": in.Purpose, "expiryHours": in.ExpiryHours}
	resp, err := s.gatewayRequest(r.Context(), http.MethodPost, "/ai/permissions", payload)
	if err != nil {
		writeError(w, http.StatusBadGateway, "permission Gateway unavailable")
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		writeError(w, http.StatusBadGateway, "permission was not accepted by the Gateway")
		return
	}
	var gateway map[string]any
	if json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&gateway) != nil {
		writeError(w, http.StatusBadGateway, "invalid permission Gateway response")
		return
	}
	gatewayID, _ := gateway["id"].(string)
	record := PermissionRecord{ID: randomID("permission"), Account: session.Account, SessionID: in.ConversationID, Scope: in.Scope, Purpose: in.Purpose, Status: "active", GatewayID: gatewayID, CreatedAt: time.Now().UTC(), ExpiresAt: time.Now().UTC().Add(time.Duration(in.ExpiryHours) * time.Hour)}
	if err := s.store.SavePermission(record); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, record)
}
func (s *Server) handlePermissionList(w http.ResponseWriter, r *http.Request, session ProductSession) {
	writeJSON(w, http.StatusOK, map[string]any{"permissions": s.store.Permissions(session.Account)})
}

func (s *Server) handleActionCreate(w http.ResponseWriter, r *http.Request, session ProductSession) {
	var in struct {
		ConversationID string   `json:"conversationId"`
		Kind           string   `json:"kind"`
		Scope          string   `json:"scope"`
		Description    string   `json:"description"`
		PayloadPreview string   `json:"payloadPreview"`
		Target         string   `json:"target"`
		Risk           string   `json:"risk"`
		Evidence       []string `json:"evidence"`
		Provider       string   `json:"provider"`
	}
	if !decodeJSON(w, r, &in, 32<<10) {
		return
	}
	if in.Kind != "tool" && in.Kind != "action" && in.Kind != "chain_action" {
		writeError(w, http.StatusBadRequest, "kind must be tool, action, or chain_action")
		return
	}
	if boundedText(in.Description, 500) == "" || boundedText(in.Scope, 80) == "" {
		writeError(w, http.StatusBadRequest, "scope and description are required")
		return
	}
	if boundedText(in.Target, 240) == "" || boundedText(in.PayloadPreview, 1000) == "" || boundedText(in.Provider, 120) == "" {
		writeError(w, http.StatusBadRequest, "target, provider, and exact payloadPreview are required")
		return
	}
	if in.Risk != "low" && in.Risk != "medium" && in.Risk != "high" && in.Risk != "critical" {
		writeError(w, http.StatusBadRequest, "risk must be low, medium, high, or critical")
		return
	}
	if len(in.Evidence) > 12 {
		writeError(w, http.StatusBadRequest, "at most 12 evidence references are allowed")
		return
	}
	evidence := cleanList(in.Evidence)
	for _, item := range evidence {
		if len([]rune(item)) > 240 {
			writeError(w, http.StatusBadRequest, "evidence reference exceeds 240 characters")
			return
		}
	}
	payload := map[string]any{"sessionId": in.ConversationID, "requester": session.Account, "scope": in.Scope, "actionType": in.Kind, "description": in.Description, "expiryHours": 1}
	resp, err := s.gatewayRequest(r.Context(), http.MethodPost, "/ai/actions", payload)
	if err != nil {
		writeError(w, http.StatusBadGateway, "action review Gateway unavailable")
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		writeError(w, http.StatusBadGateway, "action proposal was rejected by the Gateway")
		return
	}
	var gateway map[string]any
	if json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&gateway) != nil {
		writeError(w, http.StatusBadGateway, "invalid action Gateway response")
		return
	}
	gatewayID, _ := gateway["id"].(string)
	record := ActionRecord{ID: randomID("action"), Account: session.Account, ConversationID: in.ConversationID, Kind: in.Kind, Scope: boundedText(in.Scope, 80), Description: boundedText(in.Description, 500), PayloadPreview: boundedText(in.PayloadPreview, 1000), Target: boundedText(in.Target, 240), Risk: in.Risk, Evidence: evidence, Provider: boundedText(in.Provider, 120), Status: "pending_review", GatewayID: gatewayID, WalletStillNeeded: in.Kind == "chain_action", CreatedAt: time.Now().UTC()}
	if err := s.store.SaveAction(record); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, record)
}
func (s *Server) handleActionList(w http.ResponseWriter, r *http.Request, session ProductSession) {
	writeJSON(w, http.StatusOK, map[string]any{"actions": s.store.Actions(session.Account), "executionBoundary": "approval records review only; YNX AI never signs, transfers, publishes, sends, changes permissions, freezes, or bypasses Wallet/Trust"})
}
func (s *Server) handleActionReview(w http.ResponseWriter, r *http.Request, session ProductSession) {
	var in struct {
		Decision            string `json:"decision"`
		PermissionGatewayID string `json:"permissionGatewayId"`
	}
	if !decodeJSON(w, r, &in, 8<<10) {
		return
	}
	record, ok := s.store.Action(session.Account, r.PathValue("id"))
	if !ok || record.Status != "pending_review" {
		writeError(w, http.StatusNotFound, "pending action not found")
		return
	}
	if in.Decision != "approve" && in.Decision != "reject" {
		writeError(w, http.StatusBadRequest, "decision must be approve or reject")
		return
	}
	path := "/ai/actions/" + url.PathEscape(record.GatewayID) + "/" + in.Decision
	payload := map[string]any{"approver": session.Account}
	if in.Decision == "approve" {
		if in.PermissionGatewayID == "" {
			writeError(w, http.StatusBadRequest, "explicit permissionGatewayId is required for approval")
			return
		}
		permission, found := s.store.PermissionByGatewayID(session.Account, in.PermissionGatewayID)
		if !found || permission.Status != "active" || !permission.ExpiresAt.After(time.Now().UTC()) || permission.Scope != record.Scope || permission.SessionID != record.ConversationID {
			writeError(w, http.StatusForbidden, "active unexpired permission for this account, conversation, and exact scope is required")
			return
		}
		payload["permissionId"] = in.PermissionGatewayID
	}
	resp, err := s.gatewayRequest(r.Context(), http.MethodPost, path, payload)
	if err != nil {
		writeError(w, http.StatusBadGateway, "action review Gateway unavailable")
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		writeError(w, http.StatusBadRequest, "Gateway rejected the review decision")
		return
	}
	record.Status = map[string]string{"approve": "approved_not_executed", "reject": "rejected"}[in.Decision]
	record.PermissionID = in.PermissionGatewayID
	record.ReviewedAt = time.Now().UTC()
	if err := s.store.SaveAction(record); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"action": record, "executed": false, "nextBoundary": map[bool]string{true: "open YNX Wallet for a separate transaction review and signature", false: "no action executes automatically"}[record.WalletStillNeeded]})
}

func (s *Server) handleAudit(w http.ResponseWriter, r *http.Request, session ProductSession) {
	writeJSON(w, http.StatusOK, map[string]any{"audit": s.store.Audits(session.Account), "integrity": "SHA-256 linked local audit chain; Gateway retains its separate prompt-hash audit"})
}
func (s *Server) handlePrivacyGet(w http.ResponseWriter, r *http.Request, session ProductSession) {
	writeJSON(w, http.StatusOK, map[string]any{"policy": s.store.Policy(session.Account), "contentProtection": "AES-256-GCM at rest with account/conversation/message associated data", "providerBoundary": "only context explicitly included for a generation is sent; secrets and recovery material are forbidden"})
}
func (s *Server) handlePrivacyPut(w http.ResponseWriter, r *http.Request, session ProductSession) {
	var in DataPolicy
	if !decodeJSON(w, r, &in, 16<<10) {
		return
	}
	p, err := s.store.SetPolicy(session.Account, in)
	if err != nil {
		if errors.Is(err, errTaskEffectUnresolved) {
			writeError(w, http.StatusConflict, "retention change would remove access to unconfirmed task operations; recover them first")
			return
		}
		var persistence *policyPersistenceError
		if errors.As(err, &persistence) {
			// A failure after rename can have changed durable state. Keep the
			// result unconfirmed; do not disclose internal filesystem errors.
			writeError(w, http.StatusServiceUnavailable, "policy save outcome is unconfirmed")
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, p)
}
func (s *Server) handleDataDelete(w http.ResponseWriter, r *http.Request, session ProductSession) {
	if r.URL.Query().Get("confirm") != "delete-all" {
		writeError(w, http.StatusBadRequest, "confirm=delete-all is required")
		return
	}
	if err := s.store.DeleteAccount(session.Account); err != nil {
		if errors.Is(err, errTaskEffectUnresolved) {
			writeError(w, http.StatusConflict, "account has unconfirmed task operations; recover them before deletion")
			return
		}
		writeError(w, http.StatusServiceUnavailable, "account data deletion outcome is unconfirmed")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
func (s *Server) handleAppealCreate(w http.ResponseWriter, r *http.Request, session ProductSession) {
	var in struct {
		ConversationID string `json:"conversationId"`
		ActionID       string `json:"actionId"`
		Reason         string `json:"reason"`
	}
	if !decodeJSON(w, r, &in, 16<<10) {
		return
	}
	if boundedText(in.Reason, 1000) == "" {
		writeError(w, http.StatusBadRequest, "appeal reason is required")
		return
	}
	record := Appeal{ID: randomID("appeal"), Account: session.Account, ConversationID: in.ConversationID, ActionID: in.ActionID, Reason: boundedText(in.Reason, 1000), Status: "submitted_for_trust_review", TrustURL: s.cfg.TrustURL, CreatedAt: time.Now().UTC()}
	if err := s.store.SaveAppeal(record); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, record)
}
func (s *Server) handleAppealList(w http.ResponseWriter, r *http.Request, session ProductSession) {
	writeJSON(w, http.StatusOK, map[string]any{"appeals": s.store.Appeals(session.Account), "trustUrl": s.cfg.TrustURL})
}

func validateContext(policy DataPolicy, included, excluded []string) error {
	allowed := map[string]bool{}
	for _, v := range policy.AllowedContextTypes {
		allowed[v] = true
	}
	seen := map[string]bool{}
	for _, v := range cleanList(included) {
		if !allowed[v] {
			return fmt.Errorf("context type %q is not allowed by the data policy", v)
		}
		seen[v] = true
	}
	for _, v := range cleanList(excluded) {
		if seen[v] {
			return fmt.Errorf("context type %q cannot be both included and excluded", v)
		}
	}
	return nil
}
func cleanList(values []string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, v := range values {
		v = strings.TrimSpace(v)
		if v != "" && !seen[v] {
			seen[v] = true
			out = append(out, v)
		}
	}
	return out
}
func listContains(values []string, wanted string) bool {
	for _, value := range values {
		if value == wanted {
			return true
		}
	}
	return false
}
func supportedOutputLanguage(value string) bool {
	switch value {
	case "en", "zh-CN", "zh-TW", "ja", "ko", "es", "fr", "de", "pt", "ru", "ar", "id":
		return true
	default:
		return false
	}
}
func decodeJSON(w http.ResponseWriter, r *http.Request, out any, max int64) bool {
	decoder := json.NewDecoder(io.LimitReader(r.Body, max+1))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(out); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON request")
		return false
	}
	if decoder.Decode(&struct{}{}) != io.EOF {
		writeError(w, http.StatusBadRequest, "request must contain one JSON value")
		return false
	}
	return true
}
func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]any{"error": message})
}
func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' https://wallet-auth.ynxweb4.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()")
		next.ServeHTTP(w, r)
	})
}
