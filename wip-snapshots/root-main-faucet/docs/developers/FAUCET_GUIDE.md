# Faucet Guide

Local chain RPC still supports `POST /faucet` for developer smoke tests. Public faucet traffic should go through `ynx-faucetd`, which validates addresses, rate-limits per IP/address, and writes a mode-`0600` JSONL request log.

`YNX_FAUCET_UPSTREAM_MODE=authoritative` preserves the current rollback-compatible privileged RPC path. `YNX_FAUCET_UPSTREAM_MODE=bft` accepts only canonical lowercase EVM-compatible recipients, requires chain ID `6423`, derives and verifies `YNX_FAUCET_ADDRESS`, queries the exact next account nonce, signs locally, and submits only the canonical signed envelope to the loopback BFT Gateway. Supply exactly one key source: canonical `FAUCET_PRIVATE_KEY` hex or a regular mode-restricted raw 32-byte file at `YNX_FAUCET_PRIVATE_KEY_FILE`. The key must remain process-local and must never be logged or sent upstream.

Recommended env vars:

- `YNX_FAUCET_DEFAULT_AMOUNT`
- `YNX_FAUCET_MAX_AMOUNT`（推荐按你当前测试网规则设置；例如 10000）
- `YNX_FAUCET_ALLOWED_ORIGINS`（例如 `https://ynxweb4.com,https://www.ynxweb4.com,https://faucet.ynxweb4.com`）

Verify locally:

```bash
make faucet-check
```

Request:

```bash
curl -fsS -X POST http://127.0.0.1:6428/request \
  -H 'content-type: application/json' \
  -d '{"address":"ynx_developer","amount":10000}'
```
