package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/buildinfo"
	"github.com/JiahaoAlbus/YNX-Chain/internal/dex"
)

var buildCommit = "unknown"
var buildRelease = "local"
var buildTime = "unknown"

func main() {
	stateSecret, err := base64.RawStdEncoding.DecodeString(os.Getenv("YNX_DEX_STATE_HMAC_SECRET"))
	if err != nil {
		log.Fatal("YNX_DEX_STATE_HMAC_SECRET must be unpadded base64")
	}
	stateLock, err := dex.AcquireIndexOwnerLock(env("YNX_DEX_STATE_PATH", "tmp/dex/indexer-state.json"))
	if err != nil {
		log.Fatalf("acquire local DEX state writer: %v", err)
	}
	defer func() {
		if err := stateLock.Close(); err != nil {
			log.Printf("local DEX state writer close uncertain: %v", err)
		}
	}()
	store, err := dex.OpenStore(stateLock.Target(), stateSecret)
	if err != nil {
		log.Fatal(err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	var workers sync.WaitGroup
	authorizer := dex.SessionAuthorizer(dex.UnavailableAuthorizer{})
	if endpoint := strings.TrimSpace(os.Getenv("YNX_DEX_WALLET_INTROSPECTION_URL")); endpoint != "" {
		authorizer = dex.RemoteAuthorizer{URL: endpoint}
	}
	tokens, err := loadTokens(env("YNX_DEX_TOKEN_LIST_PATH", "token-lists/dex-testnet.json"))
	if err != nil {
		log.Fatal(err)
	}
	factory := strings.TrimSpace(os.Getenv("DEX_FACTORY_ADDRESS"))
	nativeREST := strings.TrimSpace(os.Getenv("YNX_DEX_NATIVE_REST_URL"))
	if factory != "" && nativeREST != "" {
		log.Fatal("DEX_FACTORY_ADDRESS and YNX_DEX_NATIVE_REST_URL are mutually exclusive configured sources")
	}
	source := "no verified YNX Testnet DEX market source configured"
	if factory != "" {
		source = "indexed unverified YNX Testnet EVM RPC observations"
	}
	if nativeREST != "" {
		source = dex.NativeSource
	}
	server, err := dex.NewServerWithSource(store, buildinfo.Info{Commit: buildCommit, Release: buildRelease, BuildTime: buildTime}, os.Getenv("YNX_DEX_INDEXER_INGESTION_KEY"), authorizer, source, tokens...)
	if err != nil {
		log.Fatal(err)
	}
	if err := server.ConfigureFinanceRead(os.Getenv("YNX_DEX_FINANCE_READ_KEY")); err != nil {
		log.Fatalf("configure Finance read integration: %v", err)
	}
	server.SetRuntimeBoundary(factory != "" || nativeREST != "", nativeREST != "")
	// Market reads and environment configuration are not custody evidence. This
	// binary cannot enable Strategy Vault execution before a future product-owned
	// signed v1.35 verifier is released and independently accepted.
	if factory != "" {
		cursorLock, err := dex.AcquireIndexOwnerLock(env("YNX_DEX_CURSOR_PATH", "tmp/dex/evm-cursor.json"))
		if err != nil {
			log.Fatalf("acquire local DEX cursor writer: %v", err)
		}
		defer func() {
			if err := cursorLock.Close(); err != nil {
				log.Printf("local DEX cursor writer close uncertain: %v", err)
			}
		}()
		startBlock, err := envUint("DEX_INDEXER_START_BLOCK", 0)
		if err != nil || startBlock == 0 {
			log.Fatal("DEX_INDEXER_START_BLOCK must be positive when DEX_FACTORY_ADDRESS is set")
		}
		confirmations, err := envUint("DEX_INDEXER_CONFIRMATIONS", 12)
		if err != nil || confirmations == 0 {
			log.Fatal("DEX_INDEXER_CONFIRMATIONS must be positive")
		}
		poller, err := dex.NewEVMPoller(store, dex.EVMPollerConfig{RPCURL: env("YNX_EVM_RPC_URL", "https://evm.ynxweb4.com"), Factory: factory, StartBlock: startBlock, Confirmations: confirmations, CursorPath: cursorLock.Target(), CursorSecret: stateSecret})
		if err != nil {
			log.Fatal(err)
		}
		server.SetEVMMarketReader(poller)
		workers.Add(1)
		go func() {
			defer workers.Done()
			ticker := time.NewTicker(5 * time.Second)
			defer ticker.Stop()
			for {
				advanced, err := poller.PollOnce(ctx)
				if err != nil {
					log.Printf("YNX DEX confirmed EVM poll failed: %v", err)
				} else if advanced {
					log.Printf("YNX DEX confirmed EVM cursor advanced")
				}
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
				}
			}
		}()
	}
	if nativeREST != "" {
		poller, err := dex.NewNativePoller(store, dex.NativePollerConfig{RESTURL: nativeREST})
		if err != nil {
			log.Fatal(err)
		}
		if _, err := poller.PollOnce(ctx); err != nil {
			log.Printf("initial native DEX poll failed; starting degraded and retrying: %v", err)
		}
		server.SetTokenProvider(poller)
		workers.Add(1)
		go func() {
			defer workers.Done()
			ticker := time.NewTicker(5 * time.Second)
			defer ticker.Stop()
			for {
				advanced, err := poller.PollOnce(ctx)
				if err != nil {
					log.Printf("YNX DEX observed native poll failed: %v", err)
				} else if advanced {
					log.Printf("YNX DEX observed native index advanced")
				}
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
				}
			}
		}()
	}
	httpServer := &http.Server{Addr: env("YNX_DEX_HTTP_ADDR", "127.0.0.1:6436"), Handler: server.Handler(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 15 * time.Second, IdleTimeout: 30 * time.Second}
	shutdownDone := make(chan error, 1)
	go func() {
		<-ctx.Done()
		// Do not release writer ownership while a previously admitted handler
		// is still active. An unconfirmed drain keeps the process/lock alive.
		shutdownDone <- httpServer.Shutdown(context.Background())
	}()
	log.Printf("YNX DEX Indexer API listening on %s", httpServer.Addr)
	serveErr := httpServer.ListenAndServe()
	stopAndDrain(stop, &workers)
	shutdownErr := <-shutdownDone
	if shutdownErr != nil {
		log.Fatalf("DEX HTTP drain failed: %v", shutdownErr)
	}
	if serveErr != nil && serveErr != http.ErrServerClosed {
		log.Fatal(serveErr)
	}
}

// Keep local writer locks held until all in-flight pollers have returned.
func stopAndDrain(stop context.CancelFunc, workers *sync.WaitGroup) {
	stop()
	workers.Wait()
}

func envUint(key string, fallback uint64) (uint64, error) {
	value := strings.TrimSpace(os.Getenv(key))
	if value == "" {
		return fallback, nil
	}
	return strconv.ParseUint(value, 10, 64)
}

type tokenList struct {
	SchemaVersion int         `json:"schemaVersion"`
	ProductID     string      `json:"productId"`
	ChainID       uint64      `json:"chainId"`
	Mainnet       bool        `json:"mainnet"`
	Tokens        []dex.Token `json:"tokens"`
	Status        string      `json:"status"`
}

func loadTokens(path string) ([]dex.Token, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, fmt.Errorf("open token list: %w", err)
	}
	defer file.Close()
	decoder := json.NewDecoder(file)
	decoder.DisallowUnknownFields()
	var list tokenList
	if err := decoder.Decode(&list); err != nil {
		return nil, fmt.Errorf("decode token list: %w", err)
	}
	if decoder.Decode(&struct{}{}) == nil {
		return nil, fmt.Errorf("decode token list: trailing JSON value")
	}
	if list.SchemaVersion != 1 || list.ProductID != "ynx-dex" || list.ChainID != dex.ChainID || list.Mainnet {
		return nil, fmt.Errorf("token list identity mismatch")
	}
	if len(list.Tokens) == 0 && list.Status != "no-owner-reviewed-test-tokens" {
		return nil, fmt.Errorf("empty token list must declare unavailable status")
	}
	if len(list.Tokens) > 0 && list.Status != "owner-reviewed-testnet" {
		return nil, fmt.Errorf("populated token list must declare reviewed status")
	}
	return list.Tokens, nil
}

func env(key, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(key)); value != "" {
		return value
	}
	return fallback
}
