package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"runtime"
	"runtime/debug"
	"strconv"
	"strings"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

func startReplicationPolling(ctx context.Context, devnet *chain.Devnet, sourceURL, key string, interval time.Duration, client *http.Client) {
	sourceURL = strings.TrimRight(strings.TrimSpace(sourceURL), "/")
	key = strings.TrimSpace(key)
	if sourceURL == "" || key == "" {
		return
	}
	if interval <= 0 {
		interval = 2 * time.Second
	}
	if client == nil {
		timeout := envDurationOrDefault("YNX_REPLICATION_REQUEST_TIMEOUT", 4*time.Minute)
		if timeout < 5*time.Second || timeout > 5*time.Minute {
			timeout = 4 * time.Minute
		}
		client = &http.Client{Timeout: timeout}
	}
	poll := func() {
		devnet.BeginReplicationAttempt()
		height, hash := devnet.LatestBlockPosition()
		payload, err := fetchReplicationSnapshot(ctx, client, sourceURL, key, height, hash)
		if err != nil {
			devnet.RecordReplicationFailure("fetch", err)
			log.Printf("authoritative replication fetch failed source=%s: %v", sourceURL, err)
			return
		}
		result, err := devnet.ApplyReplicationBatchJSON(payload)
		payload = nil
		if err != nil {
			devnet.RecordReplicationFailure("apply", err)
			log.Printf("authoritative replication apply failed source=%s: %v", sourceURL, err)
			return
		}
		devnet.RecordReplicationSuccess(result)
		if result.Applied && !result.Complete {
			// Large public-history catch-up windows leave decoded transport and
			// replaced slice backing arrays eligible for collection. Reclaim them
			// before requesting the next suffix so 2 GiB recovery nodes do not
			// accumulate several windows and enter swap/OOM churn. Steady-state
			// synchronized polls do not pay this cost.
			runtime.GC()
			debug.FreeOSMemory()
		}
		if result.Applied {
			log.Printf("authoritative replication applied source=%s height=%d hash=%s", sourceURL, result.Height, result.BlockHash)
		}
	}
	go func() {
		defer devnet.StopReplicationRuntime()
		for {
			poll()
			timer := time.NewTimer(interval)
			select {
			case <-ctx.Done():
				if !timer.Stop() {
					<-timer.C
				}
				return
			case <-timer.C:
			}
		}
	}()
}

func fetchReplicationSnapshot(ctx context.Context, client *http.Client, sourceURL, key string, afterHeight uint64, afterHash string) ([]byte, error) {
	endpoint, err := url.Parse(strings.TrimRight(sourceURL, "/") + "/internal/replication/snapshot")
	if err != nil {
		return nil, err
	}
	query := endpoint.Query()
	query.Set("afterHeight", strconv.FormatUint(afterHeight, 10))
	query.Set("afterHash", afterHash)
	endpoint.RawQuery = query.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("X-YNX-Replication-Key", key)
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("replication endpoint returned HTTP %d", resp.StatusCode)
	}
	payload, err := io.ReadAll(io.LimitReader(resp.Body, chain.MaxReplicationSnapshotBytes+1))
	if err != nil {
		return nil, err
	}
	if len(payload) > chain.MaxReplicationSnapshotBytes {
		return nil, fmt.Errorf("replication response exceeds %d bytes", chain.MaxReplicationSnapshotBytes)
	}
	presented, err := hex.DecodeString(strings.TrimSpace(resp.Header.Get("X-YNX-Replication-SHA256")))
	if err != nil || len(presented) != sha256.Size {
		return nil, fmt.Errorf("replication response signature is missing or invalid")
	}
	mac := hmac.New(sha256.New, []byte(key))
	_, _ = mac.Write(payload)
	if subtle.ConstantTimeCompare(mac.Sum(nil), presented) != 1 {
		return nil, fmt.Errorf("replication response signature mismatch")
	}
	return payload, nil
}
