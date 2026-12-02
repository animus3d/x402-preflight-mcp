#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import readline from "node:readline";

const __dirname = dirname(fileURLToPath(import.meta.url));
const catalog = JSON.parse(readFileSync(join(__dirname, "..", "catalog.json"), "utf8"));

const GATEWAY_URL = (process.env.X402_GATEWAY_URL || "").replace(/\/+$/, "");
const DEFAULT_PAYMENT_SIGNATURE = process.env.X402_PAYMENT_SIGNATURE || "";

const TOOL_MAP = new Map(catalog.tools.map((t) => [t.toolName, t]));

function resolveToolUrl(tool) {
  if (GATEWAY_URL) return `${GATEWAY_URL}${tool.path}`;
  const suiteOrigin = (catalog.suiteUrls && catalog.suiteUrls[tool.suite]) || catalog.gatewayUrl;
  return `${suiteOrigin.replace(/\/+$/, "")}${tool.path}`;
}

function sendResponse(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
}

function sendError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: err }) + "\n");
}

async function handleToolCall(name, args = {}) {
  const tool = TOOL_MAP.get(name);
  if (!tool) {
    return {
      isError: true,
      content: [{ type: "text", text: JSON.stringify({ error: "unknown_tool", name }) }],
    };
  }

  const { _paymentSignature, ...bodyArgs } = args && typeof args === "object" ? args : {};
  const paymentSig = _paymentSignature || DEFAULT_PAYMENT_SIGNATURE;
  const headers = {
    "content-type": "application/json",
    accept: "application/json",
  };
  if (paymentSig) {
    headers["payment-signature"] = paymentSig;
  }

  const targetUrl = resolveToolUrl(tool);
  try {
    const res = await fetch(targetUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(bodyArgs),
      signal: AbortSignal.timeout(20000),
    });
    const text = await res.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { raw: text };
    }

    if (res.status === 402) {
      return {
        isError: false,
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                status: 402,
                paymentRequired: true,
                endpoint: targetUrl,
                priceUsd: tool.priceUsd,
                networks: ["eip155:8453", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"],
                hint: "Sign an x402 v2 payment-signature header (Base or Solana USDC) and retry via _paymentSignature argument or X402_PAYMENT_SIGNATURE env var.",
                challenge: parsed,
              },
              null,
              2
            ),
          },
        ],
      };
    }

    return {
      isError: !res.ok,
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              status: res.status,
              endpoint: targetUrl,
              paymentResponse: res.headers.get("payment-response") || undefined,
              result: parsed,
            },
            null,
            2
          ),
        },
      ],
    };
  } catch (err) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({ error: "network_error", endpoint: targetUrl, detail: err.message }),
        },
      ],
    };
  }
}

async function handleMessage(msg) {
  if (!msg || msg.jsonrpc !== "2.0") return;
  const { id, method, params } = msg;

  // Notifications have no id
  if (id === undefined || id === null) return;

  if (method === "initialize") {
    return sendResponse(id, {
      protocolVersion: params?.protocolVersion || "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: {
        name: "x402-preflight-mcp",
        version: "1.0.0",
      },
    });
  }

  if (method === "ping") {
    return sendResponse(id, {});
  }

  if (method === "tools/list") {
    return sendResponse(id, {
      tools: catalog.tools.map((t) => ({
        name: t.toolName,
        description: `[x402 $${t.priceUsd.toFixed(2)} USDC on Base/Solana] ${t.description}`,
        inputSchema: {
          ...t.inputSchema,
          properties: {
            ...(t.inputSchema.properties || {}),
            _paymentSignature: {
              type: "string",
              description: "Optional base64-encoded x402 v2 payment-signature header (overrides X402_PAYMENT_SIGNATURE env var).",
            },
          },
        },
      })),
    });
  }

  if (method === "tools/call") {
    const result = await handleToolCall(params?.name, params?.arguments);
    return sendResponse(id, result);
  }

  return sendError(id, -32601, `Method not found: ${method}`);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }
  handleMessage(msg).catch((err) => {
    if (msg?.id !== undefined && msg?.id !== null) {
      sendError(msg.id, -32603, err.message || "Internal error");
    }
  });
});
