/**
 * The server instructions and the prompts name tools and actions in prose. Nothing
 * else ties that prose to the tools, so a renamed or removed action left it
 * pointing at something that no longer exists. These tests read both the way a
 * client does and check every name against the published tools.
 */

import { describe, it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../src/server.js";

/** snake_case words in the prose that are values or codes, not tools or actions. */
const NOT_A_NAME = new Set([
  "compliant_with_warnings", // a compliance verdict
  "register_battery_passport", // a prompt's own name
  "registry_not_ready", // a refusal code
  "unverifiable_conditional", // a finding code
]);

/**
 * The instructions and every prompt's text, plus each tool's published actions.
 * @returns the prose and a map from tool name to its actions
 */
async function readSurface(): Promise<{ prose: string; actions: Map<string, string[]> }> {
  const server = createMcpServer({ baseUrl: "https://example.invalid", apiKey: "tp_test" });
  const client = new Client({ name: "drift-test", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    let prose = client.getInstructions() ?? "";
    for (const p of (await client.listPrompts()).prompts) {
      const args = Object.fromEntries((p.arguments ?? []).map((x) => [x.name, "x"]));
      const r = await client.getPrompt({ name: p.name, arguments: args });
      prose += `\n${r.messages.map((m) => (m.content.type === "text" ? m.content.text : "")).join("\n")}`;
    }
    const actions = new Map<string, string[]>();
    for (const t of (await client.listTools()).tools) {
      const action = (t.inputSchema.properties as Record<string, { enum?: string[] }>).action;
      actions.set(t.name, action?.enum ?? []);
    }
    return { prose, actions };
  } finally {
    await client.close();
  }
}

describe("tool and action names in the instructions and prompts", () => {
  it("every snake_case name is a published tool or action", async () => {
    const { prose, actions } = await readSurface();
    const known = new Set([...actions.keys(), ...[...actions.values()].flat()]);
    const words = new Set(prose.match(/\b[a-z]+(?:_[a-z0-9]+)+\b/g) ?? []);
    const unknown = [...words].filter((w) => !known.has(w) && !NOT_A_NAME.has(w));
    expect(unknown).toEqual([]);
  });

  it("every `tool (action: x` pair names an action of that tool", async () => {
    const { prose, actions } = await readSurface();
    const pairs = [...prose.matchAll(/\b(tracepass_[a-z_]+) \(action: ([a-z_]+)/g)];
    expect(pairs.length).toBeGreaterThan(0);
    for (const [, tool, action] of pairs) {
      expect(actions.get(tool ?? ""), `${tool ?? ""} (action: ${action ?? ""})`).toContain(action);
    }
  });

  it("a question about what EU law requires is sent to the scope and template tools, not memory", async () => {
    // The MCP benchmark (runner repo, evals/mcp-benchmark) found legal questions
    // answered from the model's own knowledge with no tool call.
    const { prose } = await readSurface();
    expect(prose).toMatch(/what EU law requires[^.]*tracepass_scope \(action: check\)/);
    expect(prose).toMatch(/tracepass_templates \(action: get\)[^.]*never answer it\s+from memory/);
  });

  it("the advice to prefer suspend carries the placed-on-market exception", async () => {
    const { prose } = await readSurface();
    expect(prose).toMatch(/prefer suspend[^.]*placed on the market cannot be suspended/);
  });
});
