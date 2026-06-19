// The shared Agent SDK call — one place that turns a (systemPrompt, userMsg)
// pair into accumulated text + usage. Extracted from runBrief.ts (B2) so the
// read-only deep-dive engine (runDeepDive.ts) reuses the EXACT same invocation
// with read-only options (no Hevy MCP, no write tools). runBrief re-exports
// these for back-compat.
import { query, type Options } from "@anthropic-ai/claude-agent-sdk";
import { env } from "../config/env.js";
import { hevyMcpServers } from "./mcp.config.js";

export type AgentUsage = {
  input_tokens: number;
  output_tokens: number;
  // Under subscription OAuth auth the stable system prompt is prompt-cached, so
  // `input_tokens` reads near-zero (the real input lands in cache-read tokens).
  // Capture both cache counts so the token view isn't misleading; `total_cost_usd`
  // is the authoritative usage signal (M2 carry-over from the live M1 run).
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  total_cost_usd: number;
};

export const ZERO_USAGE: AgentUsage = {
  input_tokens: 0,
  output_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
  total_cost_usd: 0,
};

export type AgentResult = {
  text: string;
  usage: AgentUsage;
  /** Session id from the result message; enables the same-session repair round. */
  sessionId: string | null;
};

export type RunAgent = (
  systemPrompt: string,
  userMsg: string,
  opts: { hevyWrite: boolean; resume?: string },
) => Promise<AgentResult>;

// The real Agent SDK invocation (spec 02 §4).
//
// API surface verified against
// https://platform.claude.com/docs/en/agent-sdk/typescript (redirects to
// code.claude.com/docs/en/agent-sdk/typescript) on 2026-06-13 for
// @anthropic-ai/claude-agent-sdk@0.3.176: query() returns an async generator of
// SDKMessage; both result subtypes carry { total_cost_usd, usage, session_id };
// remote MCP write servers use { type:"http", url, headers }; permissionMode
// "bypassPermissions" is headless-safe because the tool surface is allowlisted.
// ⚠️ SDK billing changed 2026-06-15 (separate Agent SDK credit pool) — re-verify
// this call signature before changing it (CLAUDE.md mandate).
//
// hevyWrite=false yields the read-only shape (allowedTools: [], mcpServers: {})
// the deep-dive engine relies on — no write surface, pure analysis.
export const runAgentSdk: RunAgent = async (systemPrompt, userMsg, opts) => {
  const allowedTools = opts.hevyWrite
    ? ["mcp__hevy__create_routine", "mcp__hevy__get_routine_folders"]
    : [];
  const options: Options = {
    systemPrompt,
    model: env.MODEL_DAILY,
    mcpServers: opts.hevyWrite ? hevyMcpServers() : {},
    allowedTools,
    maxTurns: 6,
    permissionMode: "bypassPermissions",
  };
  if (opts.resume) options.resume = opts.resume;

  let text = "";
  let usage: AgentUsage = { ...ZERO_USAGE };
  let sessionId: string | null = null;

  for await (const message of query({ prompt: userMsg, options })) {
    if (message.type === "assistant") {
      for (const block of message.message.content) {
        if (block.type === "text") text += block.text;
      }
    } else if (message.type === "result") {
      sessionId = message.session_id;
      usage = {
        input_tokens: message.usage.input_tokens,
        output_tokens: message.usage.output_tokens,
        cache_read_input_tokens: message.usage.cache_read_input_tokens ?? 0,
        cache_creation_input_tokens: message.usage.cache_creation_input_tokens ?? 0,
        total_cost_usd: message.total_cost_usd,
      };
    }
  }

  return { text, usage, sessionId };
};
