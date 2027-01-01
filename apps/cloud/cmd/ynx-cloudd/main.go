package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/cloud"
)

type devWalletVerifier struct{}

func canonicalChallenge(challenge cloud.GatewayChallenge) ([]byte, error) {
	values := []any{challenge.Account, challenge.BundleID, challenge.Challenge, challenge.ExpiresAt, challenge.IssuedAt, challenge.ProductClientID, challenge.ProductDeviceAlgorithm, challenge.ProductDeviceKey, challenge.RequestDigest, challenge.Scopes, challenge.Version}
	keys := []string{"account", "bundleId", "challenge", "expiresAt", "issuedAt", "productClientId", "productDeviceAlgorithm", "productDeviceKey", "requestDigest", "scopes", "version"}
	result := []byte{'{'}
	for i, key := range keys {
		if i > 0 {
			result = append(result, ',')
		}
		encodedKey, _ := json.Marshal(key)
		encodedValue, err := json.Marshal(values[i])
		if err != nil {
			return nil, err
		}
		result = append(result, encodedKey...)
		result = append(result, ':')
		result = append(result, encodedValue...)
	}
	return append(result, '}'), nil
}

func verifyDevelopmentDeviceSignature(envelope cloud.WalletSessionEnvelope) bool {
	keyBytes, err := base64.RawURLEncoding.DecodeString(envelope.AuthorizationRequest.ProductDeviceKey)
	if err != nil {
		return false
	}
	x, y := elliptic.UnmarshalCompressed(elliptic.P256(), keyBytes)
	if x == nil {
		return false
	}
	canonical, err := canonicalChallenge(envelope.GatewayCompletion.Challenge)
	if err != nil {
		return false
	}
	digest := sha256.Sum256(append([]byte("YNX_PRODUCT_SESSION_CHALLENGE_V1\n"), canonical...))
	signature, err := base64.RawURLEncoding.DecodeString(envelope.GatewayCompletion.DeviceSignature)
	return err == nil && ecdsa.VerifyASN1(&ecdsa.PublicKey{Curve: elliptic.P256(), X: x, Y: y}, digest[:], signature)
}

func (devWalletVerifier) Verify(_ context.Context, envelope cloud.WalletSessionEnvelope) (cloud.CentralSessionClaims, error) {
	a := envelope.WalletApproval
	legacySmokeSignature := envelope.GatewayCompletion.DeviceSignature == strings.Repeat("A", 96)
	if a.WalletSignature != strings.Repeat("0", 128) || (!legacySmokeSignature && !verifyDevelopmentDeviceSignature(envelope)) {
		return cloud.CentralSessionClaims{}, fmt.Errorf("development canonical Wallet envelope rejected")
	}
	return cloud.CentralSessionClaims{VerifierVersion: "wallet-auth-v1", SessionBinding: strings.Repeat("b", 64), ProductClientID: a.ProductClientID, BundleID: a.BundleID, ProductDeviceAlgorithm: a.ProductDeviceAlgorithm, RequestDigest: a.RequestDigest, Account: a.Account, Scopes: a.GrantedScopes, IssuedAt: a.IssuedAt, ExpiresAt: a.ExpiresAt}, nil
}

func main() {
	addr := flag.String("addr", ":8092", "listen address")
	data := flag.String("data", "tmp/cloud", "bounded local data directory")
	stateFile := flag.String("state-file", "state.json", "existing original state filename inside -data; omit for default state.json startup")
	ideConfig := flag.String("ide-deployment-config", "", "original-owner private IDE catalog/runtime configuration; requires genuine Auth Source")
	ideAuthConfig := flag.String("ide-auth-source-config", "", "private commissioned Auth pool and independently admitted Source13 release/SDK pins; no migration or registration")
	ideV2Node := flag.String("ide-v2-data-node", "", "normal installed Node absolute path for V2 DATA only; pair with -ide-v2-data-bridge; does not supply authority")
	ideV2Bridge := flag.String("ide-v2-data-bridge", "", "normal installed Cloud V2 DATA bridge absolute path; pair with -ide-v2-data-node; original Source remains required")
	requireIDEDeployment := flag.Bool("require-ide-deployment", false, "refuse to serve unless original IDE deployment and V4 receiver are admitted")
	fileV2Node := flag.String("file-session-v2-node", "", "normal installed Node for original file Product Session v2")
	fileV2Bridge := flag.String("file-session-v2-bridge", "", "normal installed Cloud file-session-v2-server-entry.mjs; code only")
	fileV2Authority := flag.String("file-session-v2-authority", "", "original configured canonical HTTPS Auth authority origin; never inferred")
	fileV2Endpoint := flag.String("file-session-v2-endpoint", "", "original configured Cloud HTTPS API endpoint; actual registered web origin only")
	ideCommissionConfig := flag.String("ide-source-commissioning-config", "", "independently admitted private Auth management configuration; separate privileged existing pool")
	ideCommissionAction := flag.String("ide-source-commissioning-action", "", "explicit install or resolve only; never starts HTTP or performs a migration")
	cloudUI := flag.String("cloud-ui", "apps/cloud/web", "Cloud static files")
	docsUI := flag.String("docs-ui", "apps/docs/web", "Docs static files")
	devWallet := flag.Bool("dev-wallet", false, "enable explicit local-only Wallet test verifier")
	previewPipe := flag.Bool("local-preview-pipe", false, "bind this isolated development workspace to its local launcher pipe")
	backupDir := flag.String("backup", "", "create a verified recovery backup in this new directory and exit")
	restoreDir := flag.String("restore", "", "restore this verified recovery backup into the new data directory and exit")
	restoreStateFile := flag.String("restore-state-file", "", "exact original state filename for restore only; omit for the original state.json behavior")
	rollbackV1 := flag.String("rollback-state-v1", "", "write a verified schema-v1 rollback state to this new file and exit")
	observePending := flag.Bool("observe-pending", false, "observe the original pending snapshot without clearing or replaying it and exit")
	inspectBackup := flag.String("inspect-state-backup", "", "read-only compare the explicitly named original state and backup; never proves migration or authorizes replay")
	maxConcurrent := flag.Int("max-concurrent", 128, "maximum in-flight HTTP requests before fail-fast backpressure")
	requestsPerMinute := flag.Int("requests-per-minute", 120, "fixed-window requests per direct TCP client")
	lifecycleWorkerInterval := flag.Duration("lifecycle-worker-interval", 2*time.Second, "interval for recovering persisted pending storage lifecycle transitions")
	lifecycleWorkerBatch := flag.Int("lifecycle-worker-batch", 8, "maximum pending storage lifecycle transitions claimed per worker cycle")
	exitMode := flag.Bool("user-exit-mode", false, "disable new writes while preserving authentication, read, export, revoke, cancel, trash and delete paths")
	checkRegistrations := flag.String("check-ide-registrations", "", "only check compiled IDE V13 selections against a protected release pin and exit")
	// Go flag parsing stops at the first positional argument. Never let a
	// misplaced or repeated inspection switch fall through to serving.
	checking := false
	for i, arg := range os.Args[1:] {
		name, _, inline := strings.Cut(arg, "=")
		if name != "-check-ide-registrations" && name != "--check-ide-registrations" {
			continue
		}
		if i != 0 || (inline && len(os.Args) != 2) || (!inline && len(os.Args) != 3) {
			os.Exit(64)
		}
		checking = true
	}
	flag.Parse()
	if checking {
		if *checkRegistrations == "" {
			os.Exit(64)
		}
		report := reviewIDERegistrationFile(*checkRegistrations)
		if json.NewEncoder(os.Stdout).Encode(report) != nil {
			os.Exit(74)
		}
		if report.Status != "STATIC_MATCH" {
			os.Exit(78)
		}
		return
	}
	var preview *localPreviewBinding
	if *previewPipe {
		if !*devWallet || *addr != "127.0.0.1:0" || *requireIDEDeployment || originalIDEDeploymentStartup != nil ||
			*ideAuthConfig != "" || *ideConfig != "" || *ideV2Node != "" || *ideV2Bridge != "" ||
			*fileV2Node != "" || *fileV2Bridge != "" || *fileV2Authority != "" || *fileV2Endpoint != "" ||
			*ideCommissionConfig != "" || *ideCommissionAction != "" || *backupDir != "" || *restoreDir != "" ||
			*rollbackV1 != "" || *observePending || *inspectBackup != "" {
			log.Fatal("launcher pipe requires the dedicated loopback development service")
		}
		var bindingErr error
		preview, bindingErr = readLocalPreviewBinding(os.Stdin)
		if bindingErr != nil {
			log.Fatal("invalid or missing local preview launcher pipe")
		}
	}
	restoreStateSpecified := false
	stateFileSpecified := false
	inspectBackupSpecified := false
	flag.Visit(func(f *flag.Flag) {
		if f.Name == "restore-state-file" {
			restoreStateSpecified = true
		}
		if f.Name == "state-file" {
			stateFileSpecified = true
		}
		if f.Name == "inspect-state-backup" {
			inspectBackupSpecified = true
		}
	})
	if inspectBackupSpecified && (!stateFileSpecified || *inspectBackup == "") {
		log.Fatal("-inspect-state-backup requires explicit -state-file and backup filename")
	}
	if stateFileSpecified && (*stateFile == "" || *stateFile == "." || *stateFile == ".." || filepath.Base(*stateFile) != *stateFile || !fs.ValidPath(*stateFile) || *stateFile == "recovery-manifest.json") {
		log.Fatal("-state-file must be one original state filename within -data")
	}
	if stateFileSpecified && (*restoreDir != "" || *backupDir != "") {
		log.Fatal("-state-file selects an existing service state, not a backup or restore source")
	}
	if restoreStateSpecified && *restoreDir == "" {
		log.Fatal("-restore-state-file requires -restore")
	}
	if *requireIDEDeployment && (*ideAuthConfig == "" || *ideConfig == "" || *ideV2Node == "" || *ideV2Bridge == "" ||
		*devWallet || *ideCommissionConfig != "" || *ideCommissionAction != "" ||
		*backupDir != "" || *restoreDir != "" || *rollbackV1 != "" || *observePending || inspectBackupSpecified) {
		log.Fatal("protected Cloud deployment requires the original Auth, runtime and V2 DATA configuration")
	}
	// A partial build can construct the V2 authority while its binary body
	// implementation unconditionally refuses every original V5 request.
	// Reject it before opening private configuration, storage or a listener.
	if *requireIDEDeployment && !ideProtectedTransportsCompiled {
		log.Fatal("protected Cloud deployment requires the complete V2 Auth, V4 receiver, V5 binary HTTP and reviewed LINK TLS build")
	}
	if *ideCommissionConfig != "" || *ideCommissionAction != "" {
		if *fileV2Node != "" || *fileV2Bridge != "" || *fileV2Authority != "" || *fileV2Endpoint != "" || *ideConfig != "" || *ideAuthConfig != "" || *ideV2Node != "" || *ideV2Bridge != "" || *backupDir != "" || *restoreDir != "" || *rollbackV1 != "" || *observePending || inspectBackupSpecified || *devWallet || originalIDEDeploymentStartup != nil {
			log.Fatal(errIDECommissioning)
		}
		receipt, err := runIDECommissioning(context.Background(), *ideCommissionConfig, *ideCommissionAction)
		if receipt.CaptureSHA256 != "" {
			if json.NewEncoder(os.Stdout).Encode(map[string]any{"captureSHA256": receipt.CaptureSHA256, "committed": receipt.Committed, "dataOnly": true, "sourceInstalled": false}) != nil {
				log.Fatal(errIDECommissioning)
			}
		}
		if err != nil {
			log.Fatal(errIDECommissioning)
		}
		return
	}
	if *lifecycleWorkerInterval < 100*time.Millisecond || *lifecycleWorkerInterval > time.Minute {
		log.Fatal("-lifecycle-worker-interval must be between 100ms and 1m")
	}
	if *lifecycleWorkerBatch < 1 || *lifecycleWorkerBatch > 64 {
		log.Fatal("-lifecycle-worker-batch must be between 1 and 64")
	}
	operations := 0
	for _, value := range []string{*backupDir, *restoreDir, *rollbackV1} {
		if value != "" {
			operations++
		}
	}
	if *observePending {
		operations++
	}
	if inspectBackupSpecified {
		operations++
	}
	if operations > 1 {
		log.Fatal("-backup, -restore, -rollback-state-v1, -observe-pending and -inspect-state-backup are mutually exclusive")
	}
	if inspectBackupSpecified {
		evidence, err := cloud.InspectOriginalStateEvidence(filepath.Join(*data, *stateFile), *inspectBackup)
		if err != nil {
			log.Fatal(err)
		}
		if err = json.NewEncoder(os.Stdout).Encode(evidence); err != nil {
			log.Fatal(err)
		}
		return
	}
	if *observePending {
		observation, err := cloud.ObserveOriginalPendingCommit(filepath.Join(*data, *stateFile))
		if err != nil {
			log.Fatal(err)
		}
		if err = json.NewEncoder(os.Stdout).Encode(map[string]any{
			"action": observation.Action, "objectId": observation.ObjectID,
			"integrity": observation.Integrity, "outcome": observation.Outcome,
			"observationOnly": true, "replayAuthorized": false,
		}); err != nil {
			log.Fatal(err)
		}
		return
	}
	if *backupDir != "" {
		manifest, err := cloud.CreateRecoveryBackup(*data, *backupDir, "operator-backup-of-configured-object-store", time.Now())
		if err != nil {
			log.Fatal(err)
		}
		log.Printf("recovery backup verified: %d files at %s", len(manifest.Files), *backupDir)
		return
	}
	if *restoreDir != "" {
		var manifest cloud.RecoveryManifest
		var err error
		if restoreStateSpecified {
			manifest, err = cloud.RestoreRecoveryBackupWithStateFile(*restoreDir, *data, *restoreStateFile)
		} else {
			manifest, err = cloud.RestoreRecoveryBackup(*restoreDir, *data)
		}
		if err != nil {
			log.Fatal(err)
		}
		log.Printf("recovery restore verified: %d files into %s", len(manifest.Files), *data)
		if restoreStateSpecified && *restoreStateFile != "state.json" {
			log.Printf("restored original state file %q; normal service startup uses state.json by default; use -state-file to select the original", *restoreStateFile)
		}
		return
	}
	if *rollbackV1 != "" {
		if err := cloud.RollbackStateToV1(filepath.Join(*data, *stateFile), *rollbackV1); err != nil {
			log.Fatal(err)
		}
		log.Printf("schema-v1 rollback state written to %s; current state was not modified", *rollbackV1)
		return
	}
	verifier := cloud.WalletVerifier(cloud.UnavailableWalletVerifier{})
	if u := os.Getenv("YNX_WALLET_VERIFY_URL"); u != "" {
		verifier = cloud.RemoteWalletVerifier{BaseURL: u, Token: os.Getenv("YNX_WALLET_VERIFY_TOKEN")}
	}
	if *devWallet {
		if !strings.HasPrefix(*addr, "127.0.0.1:") && !strings.HasPrefix(*addr, "localhost:") {
			log.Fatal("-dev-wallet requires a loopback listen address")
		}
		verifier = devWalletVerifier{}
	}
	ai := cloud.AIProvider(cloud.UnavailableAIProvider{})
	if u := os.Getenv("YNX_AI_GATEWAY_URL"); u != "" {
		ai = cloud.RemoteAIProvider{BaseURL: u, Token: os.Getenv("YNX_AI_GATEWAY_TOKEN"), Model: os.Getenv("YNX_AI_MODEL")}
	}
	trust := cloud.TrustSink(cloud.LocalAuditTrustSink{})
	if u := os.Getenv("YNX_TRUST_URL"); u != "" {
		trust = cloud.RemoteTrustSink{BaseURL: u, Token: os.Getenv("YNX_TRUST_TOKEN")}
	}
	var objects cloud.ObjectStore = cloud.LocalObjectStore{Root: filepath.Join(*data, "objects")}
	if u := os.Getenv("YNX_OBJECT_STORE_URL"); u != "" {
		objects = cloud.RemoteObjectStore{BaseURL: u, Token: os.Getenv("YNX_OBJECT_STORE_TOKEN"), DirectUploadOrigin: os.Getenv("YNX_DIRECT_UPLOAD_ORIGIN")}
	}
	ideStartup, ideSource, err := prepareOriginalIDEDeploymentStartup(context.Background(), *ideAuthConfig, *ideConfig, originalIDEDeploymentStartup, *requireIDEDeployment)
	var ideRuntime *ideRuntimeOwner
	closeIDESource := func() {
		if ideRuntime != nil && !ideRuntime.finiteCleanupComplete() {
			log.Print(errIDEClose)
			return
		}
		if ideSource != nil && ideSource.Close() != nil {
			log.Print(errIDESourceClose)
		}
	}
	defer closeIDESource()
	if err != nil {
		closeIDESource()
		switch err {
		case errIDEVerifierEntries, errIDERegistrations:
			log.Fatal(err)
		}
		log.Fatal("original IDE Auth Source or runtime configuration unavailable")
	}
	ideStartup, err = resolveIDEV2DATANormalStartup(context.Background(), ideStartup, *ideV2Node, *ideV2Bridge)
	if err != nil {
		closeIDESource()
		log.Fatal(errIDEV2DATAStartup)
	}
	var fileV2 *cloud.OriginalCloudFileSessionV2
	if *fileV2Node != "" || *fileV2Bridge != "" || *fileV2Authority != "" || *fileV2Endpoint != "" {
		fileV2, err = cloud.NewOriginalCloudFileSessionV2(context.Background(), cloud.OriginalCloudFileSessionV2Config{Node: *fileV2Node, Bridge: *fileV2Bridge, AuthorityEndpoint: *fileV2Authority, CloudEndpoint: *fileV2Endpoint})
		if err != nil {
			closeIDESource()
			log.Fatal("original file Product Session v2 configuration unavailable")
		}
	}
	service, err := cloud.New(cloud.Config{StatePath: filepath.Join(*data, *stateFile), RequireExistingState: stateFileSpecified, ObjectDir: filepath.Join(*data, "objects"), WalletVerifier: verifier, AIProvider: ai, TrustSink: trust, ObjectStore: objects, ReleaseCommit: os.Getenv("YNX_RELEASE_COMMIT"), ReleaseVersion: os.Getenv("YNX_RELEASE_VERSION"), ExitMode: *exitMode})
	if err != nil {
		closeIDESource()
		log.Fatal(err)
	}
	workerCtx, stopWorker := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stopWorker()
	if preview != nil {
		go preview.watch(stopWorker)
	}
	workerDone := make(chan struct{})
	go func() {
		defer close(workerDone)
		run := func() {
			result, err := service.RecoverPendingStorageTransitions(workerCtx, *lifecycleWorkerBatch)
			if err != nil {
				if workerCtx.Err() == nil {
					log.Printf("storage lifecycle recovery worker failed: %v", err)
				}
				return
			}
			if result.Claimed > 0 {
				log.Printf("storage lifecycle recovery worker claimed=%d completed=%d failed=%d", result.Claimed, result.Completed, result.Failed)
			}
		}
		run()
		ticker := time.NewTicker(*lifecycleWorkerInterval)
		defer ticker.Stop()
		for {
			select {
			case <-workerCtx.Done():
				return
			case <-ticker.C:
				run()
			}
		}
	}()
	defer func() {
		stopWorker()
		service.RetireStateCalls()
		service.RetireOwnedWorkers()
		<-workerDone
		_ = service.JoinStateCalls(context.Background())
		_ = service.JoinOwnedWorkers(context.Background())
		if err := service.Close(); err != nil {
			log.Printf("cloud service close failed: %v", err)
		}
	}()
	apiServer := cloud.NewServerWithLimits(service, cloud.ServerLimits{MaxConcurrent: *maxConcurrent, RequestsPerMinute: *requestsPerMinute})
	if fileV2 != nil {
		if err := apiServer.EnableOriginalCloudFileSessionV2(fileV2); err != nil {
			closeIDESource()
			log.Fatal("original file Product Session v2 configuration unavailable")
		}
	}
	ideRuntime, err = attachOriginalIDEDeploymentRuntime(workerCtx, apiServer, ideStartup)
	closeIDE := func() {
		if ideRuntime != nil {
			if err := ideRuntime.Close(); err != nil {
				log.Print(errIDEClose)
			}
		}
		closeIDESource()
	}
	defer closeIDE()
	if err != nil {
		closeIDE()
		if err == errIDEListenerStartup {
			log.Fatal(errIDEListenerStartup)
		}
		log.Fatal(errIDEStartup)
	}
	if *requireIDEDeployment && (ideRuntime == nil || ideRuntime.finiteGETError != nil || missingIDEValue(ideRuntime.finiteGET)) {
		closeIDE()
		log.Fatal(errIDEFiniteGETUnavailable)
	}
	if *requireIDEDeployment && ideRuntime.v2AuthorityError != nil {
		closeIDE()
		log.Fatal("original Cloud V2 deployment authority unavailable")
	}
	if ideRuntime == nil {
		log.Print("IDE deployment runtime unavailable: original Auth/config producer not supplied")
	} else if ideRuntime.finiteGETError != nil {
		log.Print(errIDEFiniteGETUnavailable)
	}
	mux := cloudHTTPMux(apiServer.Handler(), *cloudUI, *docsUI)
	server := &http.Server{Addr: *addr, Handler: apiServer.WrapIDEProjectRuntime(cloud.SecureHandlerWithDirectUploadOrigin(mux, os.Getenv("YNX_DIRECT_UPLOAD_ORIGIN"))), ReadHeaderTimeout: 5e9, ReadTimeout: 15e9, WriteTimeout: 30e9, IdleTimeout: 60e9}
	if ideRuntime != nil {
		ideRuntime.requests = newIDERequestDrain()
		server.Handler = ideRuntime.requests.wrap(server.Handler)
	}
	serverErrors := make(chan error, 1)
	go func() {
		if *devWallet && *addr == "127.0.0.1:0" && ideRuntime == nil && fileV2 == nil {
			if preview != nil {
				server.Handler = preview.guard(server.Handler)
			}
			serverErrors <- serveLocalPreview(server)
			return
		}
		serverErrors <- serveOriginalIDEHTTP(server, ideRuntime)
	}()
	log.Printf("ynx-cloudd listening on %s; durability is bounded local persistence, not production storage", *addr)
	select {
	case err := <-serverErrors:
		if err != nil && err != http.ErrServerClosed {
			if ideRuntime != nil {
				retireOriginalIDEListener(ideRuntime)
				ideRuntime.requests.Retire()
				_ = server.Close()
				<-ideRuntime.requests.done
			}
			closeIDE()
			log.Fatal(err)
		}
	case <-workerCtx.Done():
		if ideRuntime != nil {
			retireOriginalIDEListener(ideRuntime)
			ideRuntime.requests.Retire()
		}
		shutdownCtx, cancelShutdown := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancelShutdown()
		if err := server.Shutdown(shutdownCtx); err != nil {
			log.Printf("ynx-cloudd graceful shutdown failed: %v", err)
			_ = server.Close()
		}
		if err := <-serverErrors; err != nil && err != http.ErrServerClosed {
			log.Printf("ynx-cloudd stopped with server error: %v", err)
		}
		if ideRuntime != nil {
			// Closing sockets cancels their contexts but is not physical handler
			// drain. Keep the same Source/pools alive until every handler exits.
			<-ideRuntime.requests.done
		}
	}
}

// The preview launcher reads one bound address from its private child pipe.
// Binding port zero here avoids testing a free port and handing it to another
// process. Never redirect an authorized listener into this local test mode.
func serveLocalPreview(server *http.Server) error {
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return err
	}
	defer listener.Close()
	address := listener.Addr().String()
	server.Handler = localPreviewOrigin(address, server.Handler)
	if _, err := fmt.Fprintln(os.Stdout, address); err != nil {
		return err
	}
	return server.Serve(listener)
}

func localPreviewOrigin(address string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origins := r.Header.Values("Origin")
		site := r.Header.Get("Sec-Fetch-Site")
		if r.Host != address || len(origins) > 1 || (len(origins) == 1 && origins[0] != "http://"+address) ||
			(site != "" && site != "none" && site != "same-origin") {
			http.Error(w, "Local preview only", http.StatusForbidden)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}

func cloudHTTPMux(api http.Handler, cloudUI, docsUI string) *http.ServeMux {
	mux := http.NewServeMux()
	mux.Handle("/api/", api)
	mux.Handle("/health", api)
	mux.Handle("/health/", api)
	// The standalone Web client uses the same /cloud/api/v1 mount as
	// the reverse proxy. Route in process so POST bodies, authorization
	// and the original request lifetime survive without a redirect.
	webAPI := http.StripPrefix("/cloud", api)
	mux.HandleFunc("/cloud/api/v1/", func(w http.ResponseWriter, r *http.Request) {
		// IDE proofs and the protected listener use only their canonical
		// target. They must never acquire a second spelling via this mount.
		route, _, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/cloud/api/v1/"), "/")
		if route == "ide" {
			http.NotFound(w, r)
			return
		}
		webAPI.ServeHTTP(w, r)
	})
	mux.Handle("/cloud/", http.StripPrefix("/cloud/", http.FileServer(http.Dir(cloudUI))))
	mux.Handle("/docs/", http.StripPrefix("/docs/", http.FileServer(http.Dir(docsUI))))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/cloud/", http.StatusTemporaryRedirect)
	})
	return mux
}
