/**
 * The DPP Assistant's tool descriptions say only what a tool does. Anthropic's
 * connector directory asks submitters to confirm that "tool descriptions contain
 * no instructions about model behavior, other tools, or external instruction
 * sources", so the answer rules live in the server instructions and in each
 * answer (withClosingDisclaimer), never in a description or a parameter's text.
 * Read over tools/list, the way a directory reads them.
 */
import { describe, it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  COMPLIANCE_INSTRUCTIONS,
  SOURCE_RULE,
  complianceResult,
  createComplianceMcpServer,
} from "../src/compliance-server.js";

/** Phrases that tell the model what to do rather than say what the tool does. */
const INSTRUCTION =
  /\b(use it|use only|use "|ask the user|call (it|again|this)|never (pass|invent|say|rank|call|guess)|you must|say so|do not|don't|keep every|before (running|calling)|rather than guess|instead of calling|only when the user)\b/i;

async function listTools() {
  const server = createComplianceMcpServer({ baseUrl: "https://app.example", apiKey: "tp_test" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "descriptions-test", version: "0.0.0" });
  await client.connect(clientSide);
  const { tools } = await client.listTools();
  await client.close();
  return tools;
}

/**
 * Every description string in a JSON schema, nested ones included.
 * @param node a JSON schema, or any value inside one
 * @returns the description strings found, in document order
 */
function schemaTexts(node: unknown): string[] {
  if (!node || typeof node !== "object") return [];
  const own = (node as { description?: unknown }).description;
  return [
    ...(typeof own === "string" ? [own] : []),
    ...Object.values(node as Record<string, unknown>).flatMap(schemaTexts),
  ];
}

describe("DPP Assistant tool descriptions carry no model instructions", () => {
  it("no description or parameter text instructs the model", async () => {
    for (const tool of await listTools()) {
      for (const text of [tool.description ?? "", ...schemaTexts(tool.inputSchema)]) {
        expect(text, `${tool.name}: ${text}`).not.toMatch(INSTRUCTION);
      }
    }
  });

  it("no tool's text names another tool", async () => {
    const tools = await listTools();
    for (const tool of tools) {
      const texts = [tool.description ?? "", ...schemaTexts(tool.inputSchema)].join(" ");
      for (const other of tools) {
        if (other.name !== tool.name) expect(texts, tool.name).not.toContain(other.name);
      }
    }
  });

  it("the source rule still reaches the model: in the instructions and in every answer", () => {
    expect(COMPLIANCE_INSTRUCTIONS).toMatch(/Use only what the tools return/);
    expect(COMPLIANCE_INSTRUCTIONS).toMatch(/Never call an answer advice/);
    expect(COMPLIANCE_INSTRUCTIONS).toMatch(/not_covered/);
    const answer = complianceResult({
      status: 200,
      ok: true,
      body: { status: "answered", disclaimer: "Regulatory information, not legal advice." },
    });
    expect(answer.content.map((c) => c.text)).toContain(SOURCE_RULE);
  });
});
