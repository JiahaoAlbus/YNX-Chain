package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/bftgateway"
	"github.com/JiahaoAlbus/YNX-Chain/internal/buildinfo"
	"github.com/JiahaoAlbus/YNX-Chain/internal/mutationfreeze"
)

var (
	buildCommit  = "unknown"
	buildRelease = "local"
	buildTime    = "unknown"
)

func main() {
	cutoverAuthorizedDefault, cutoverConfigErr := envBool("YNX_BFT_GATEWAY_PUBLIC_CUTOVER_AUTHORIZED", false)
	migrationHeightDefault, migrationConfigErr := envUint64OrDefault("YNX_BFT_GATEWAY_MIGRATION_HEIGHT", 0)
	httpAddr := flag.String("http", envOrDefault("YNX_BFT_GATEWAY_HTTP_ADDR", "127.0.0.1:27620"), "BFT compatibility gateway HTTP listen address")
	cometRPCURL := flag.String("comet-rpc", envOrDefault("YNX_BFT_GATEWAY_COMET_RPC_URL", "http://127.0.0.1:27757"), "private CometBFT RPC URL")
	migrationHeight := flag.Uint64("migration-height", migrationHeightDefault, "approved authoritative migration height")
	migrationBlockHash := flag.String("migration-block-hash", envOrDefault("YNX_BFT_GATEWAY_MIGRATION_BLOCK_HASH", ""), "approved authoritative migration block hash")
	publicCutoverAuthorized := flag.Bool("public-cutover-authorized", cutoverAuthorizedDefault, "explicitly authorize public-cutover readiness after all other gates pass")
	showBuildInfo := flag.Bool("build-info", false, "print embedded build identity and exit without constructing or starting the gateway")
	observer := registerPQObserverFlags(flag.CommandLine)
	flag.Parse()
	if flag.NArg() != 0 {
		fmt.Fprintln(os.Stderr, "unexpected positional arguments; use --help for Gateway options")
		os.Exit(2)
	}

	if *showBuildInfo {
		if err := json.NewEncoder(os.Stdout).Encode(currentBuildInfo()); err != nil {
			log.Fatal(err)
		}
		return
	}
	if cutoverConfigErr != nil {
		log.Fatal(cutoverConfigErr)
	}
	if migrationConfigErr != nil {
		log.Fatal(migrationConfigErr)
	}

	config := bftgateway.Config{
		CometRPCURL: *cometRPCURL, Build: currentBuildInfo(), PublicCutoverAuthorized: *publicCutoverAuthorized,
		MigrationHeight: *migrationHeight, MigrationBlockHash: *migrationBlockHash,
	}
	pins, err := pqObserverStartupPins(flag.CommandLine, observer)
	if err != nil {
		log.Fatal(err)
	}
	config.PQContractObserverPins = pins
	gateway, err := bftgateway.New(config)
	if err != nil {
		log.Fatal(err)
	}
	upstreamOrigin, err := cometRPCOrigin(*cometRPCURL)
	if err != nil {
		log.Fatal(err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	address := *httpAddr
	if address == "" {
		address = ":http" // Preserve the default used by http.Server.ListenAndServe.
	}
	listener, err := net.Listen("tcp", address)
	if err != nil {
		log.Fatal(err)
	}
	server := &http.Server{Handler: mutationfreeze.FromEnv(gateway.Handler()), ReadHeaderTimeout: 5 * time.Second}

	log.Printf("YNX BFT Gateway listening on http://%s with private CometBFT RPC %s", listener.Addr(), upstreamOrigin)
	if err := serveGatewayHTTP(ctx, stop, server, listener, 5*time.Second); err != nil {
		log.Fatal(err)
	}
}

func cometRPCOrigin(configuredURL string) (string, error) {
	upstream, err := url.Parse(strings.TrimSpace(configuredURL))
	if err != nil || upstream.Hostname() == "" || (upstream.Scheme != "http" && upstream.Scheme != "https") {
		return "", errors.New("CometBFT RPC URL must use HTTP or HTTPS and include a host")
	}
	origin := url.URL{Scheme: upstream.Scheme, Host: upstream.Host}
	return origin.String(), nil
}

func serveGatewayHTTP(ctx context.Context, stopWatchingSignals context.CancelFunc, server *http.Server, listener net.Listener, timeout time.Duration) error {
	served := make(chan error, 1)
	go func() { served <- server.Serve(listener) }()
	select {
	case err := <-served:
		return err
	case <-ctx.Done():
	}
	// The first signal requests a graceful drain. Restore the default signal
	// behavior before draining so an operator can interrupt it explicitly.
	stopWatchingSignals()

	// Shutdown closes the listener before waiting for active requests. Wait
	// here for that drain as well as the listener, so main cannot exit early.
	drain, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	var closeErr error
	shutdownErr := server.Shutdown(drain)
	if shutdownErr != nil {
		closeErr = server.Close()
	}
	serveErr := <-served
	if errors.Is(serveErr, http.ErrServerClosed) {
		serveErr = nil
	}
	return errors.Join(serveErr, shutdownErr, closeErr)
}

func envBool(key string, fallback bool) (bool, error) {
	value := strings.ToLower(strings.TrimSpace(os.Getenv(key)))
	if value == "" {
		return fallback, nil
	}
	if value == "true" {
		return true, nil
	}
	if value == "false" {
		return false, nil
	}
	return false, fmt.Errorf("%s must be true or false", key)
}

func currentBuildInfo() buildinfo.Info {
	return buildinfo.Normalize(buildinfo.Info{
		Commit:    strings.TrimSpace(buildCommit),
		Release:   strings.TrimSpace(buildRelease),
		BuildTime: strings.TrimSpace(buildTime),
	})
}

func envOrDefault(key, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(key)); value != "" {
		return value
	}
	return fallback
}

func envUint64OrDefault(key string, fallback uint64) (uint64, error) {
	value := strings.TrimSpace(os.Getenv(key))
	if value == "" {
		return fallback, nil
	}
	parsed, err := strconv.ParseUint(value, 10, 64)
	if err != nil {
		return 0, fmt.Errorf("%s must be an unsigned integer", key)
	}
	return parsed, nil
}
