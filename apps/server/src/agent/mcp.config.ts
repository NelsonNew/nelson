// The Hevy MCP server — the ONLY MCP server in the system, exposing the write
// path (create_routine) the agent is allowed to touch (spec 02 §4). This is a
// remote HTTP MCP endpoint, distinct from the REST `HEVY_API_KEY` read
// connector in connectors/hevy.ts.
//
// Returns {} when HEVY_MCP_URL is unset so a no-Hevy / --no-hevy run is a
// clean no-op rather than a misconfigured server. The auth header shape should
// be confirmed against the Hevy MCP docs; we default to the same `api-key`
// header the REST connector uses (connectors/hevy.ts), overridable with a full
// Authorization value via HEVY_MCP_AUTH.
import type { McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import { env } from "../config/env.js";

function hevyMcpHeaders(): Record<string, string> {
  if (env.HEVY_MCP_AUTH) return { Authorization: env.HEVY_MCP_AUTH };
  if (env.HEVY_API_KEY) return { "api-key": env.HEVY_API_KEY };
  return {};
}

export function hevyMcpServers(): Record<string, McpServerConfig> {
  if (!env.HEVY_MCP_URL) return {};
  return {
    hevy: {
      type: "http",
      url: env.HEVY_MCP_URL,
      headers: hevyMcpHeaders(),
    },
  };
}
