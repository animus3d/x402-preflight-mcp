import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const binPath = join(__dirname, "..", "bin", "x402-preflight-mcp.mjs");

test("MCP stdio server responds to initialize and lists all 16 x402 tools", async () => {
  const child = spawn(process.execPath, [binPath], { stdio: ["pipe", "pipe", "pipe"] });
  const responses = [];

  const done = new Promise((resolve, reject) => {
    let buf = "";
    child.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const lines = buf.split("\n");
      buf = lines.pop();
      for (const line of lines) {
        if (line.trim()) responses.push(JSON.parse(line));
        if (responses.length >= 2) resolve();
      }
    });
    child.on("error", reject);
    setTimeout(() => reject(new Error("timeout waiting for MCP responses")), 5000);
  });

  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } }) + "\n");
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\n");

  await done;
  child.kill();

  assert.equal(responses[0].result.serverInfo.name, "x402-preflight-mcp");
  assert.equal(responses[1].result.tools.length, 16);
  assert.ok(responses[1].result.tools.some((t) => t.name === "solidity_quickscan"));
  assert.ok(responses[1].result.tools.some((t) => t.name === "evm_tx_risk_preflight"));
  assert.ok(responses[1].result.tools.some((t) => t.name === "github_actions_supplychain_pin"));
});
