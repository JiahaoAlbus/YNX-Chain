import hardhatEthers from "@nomicfoundation/hardhat-ethers";
import { defineConfig } from "hardhat/config";

// Local simulated comparison only. Separate paths preserve other build inputs.
export default defineConfig({
  plugins: [hardhatEthers],
  solidity: { preferWasm:true, compilers:[{version:"0.8.24",settings:{optimizer:{enabled:true,runs:200}}}] },
  paths: { sources:"./contracts/dex", tests:"./test/contracts/dex", artifacts:"./tmp/dex-sdk-local-check-20261205/artifacts", cache:"./tmp/dex-sdk-local-check-20261205/cache" },
  networks: { dexTest:{type:"edr-simulated",chainType:"l1"} },
});
