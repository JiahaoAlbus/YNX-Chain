#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."
npm run hardhat:build
npm run contracts:selectors
python3 -B ./scripts/verify/check_migrated_contract_fixture.py
node --test ./scripts/contracts/hardhat-zod4-compat.test.mjs
node ./scripts/verify/contract-tooling-check.mjs
