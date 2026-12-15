/**
 * Unknown input is refused on all three servers, not silently dropped. A dropped key is
 * worst on the DPP Assistant: a misnamed fact in scope_check would produce an answer that
 * ignores it, with nothing to say so. Checked over a real MCP client, so the SDK's own
 * JSON-Schema conversion and validation are part of what is tested.
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createComplianceMcpServer } from "../src/compliance-server.js";
import { createMcpServer } from "../src/server.js";
import { createSupplierMcpServer } from "../src/supplier-server.js";

const baseUrl = "https://app.example";
const SERVERS: [string, () => McpServer][] = [
  ["main", () => createMcpServer({ baseUrl, apiKey: "tp_test" })],
  ["compliance", () => createComplianceMcpServer({ baseUrl, apiKey: "tp_test" })],
  ["supplier", () => createSupplierMcpServer({ baseUrl, token: "tok" })],
];

/**
 * Connect a real client to a server, with the platform answering 200 to every call.
 * @param build builds the server under test
 * @returns the client and the spy on the platform calls
 */
async function connect(build: () => McpServer) {
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() =>
    Promise.resolve(
      new Response(JSON.stringify({ status: "ok" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    ),
  );
  const client = new Client({ name: "strict-test", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([build().connect(a), client.connect(b)]);
  return { client, fetchSpy };
}

/**
 * Every object in a JSON Schema that names its properties but accepts others too.
 * A map (`facts`, `fieldValues`) names none, so it is open on purpose and not listed.
 * @param node the schema, or part of one
 * @param path where in the schema the node sits
 * @returns the paths of the open objects
 */
function openObjects(node: unknown, path: string): string[] {
  if (node === null || typeof node !== "object") return [];
  const schema = node as Record<string, unknown>;
  const open = "properties" in schema && schema.additionalProperties !== false;
  return [
    ...(open ? [path] : []),
    ...Object.entries(schema)
      .filter(([key]) => key !== "examples")
      .flatMap(([key, value]) => openObjects(value, `${path}.${key}`)),
  ];
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each(SERVERS)("%s server", (_name, build) => {
  it("publishes no object schema that accepts unknown keys", async () => {
    const { client } = await connect(build);
    const { tools } = await client.listTools();
    await client.close();
    expect(tools.length).toBeGreaterThan(0);
    expect(tools.flatMap((t) => openObjects(t.inputSchema, t.name))).toEqual([]);
  });

  it("refuses an unknown key on every tool, naming it, without calling the platform", async () => {
    const { client, fetchSpy } = await connect(build);
    const { tools } = await client.listTools();
    for (const tool of tools) {
      const result = await client.callTool({ name: tool.name, arguments: { notAnInput: 1 } });
      expect(result.isError, tool.name).toBe(true);
      expect(JSON.stringify(result.content), tool.name).toContain("notAnInput");
    }
    await client.close();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("valid calls still go through", () => {
  it.each([
    ["scope_check", { category: "battery", facts: { "battery.capacityKWh": 10 } }],
    ["scope_check", { category: "battery", placedOnMarket: { date: "2027-02" } }],
    ["get_profile", undefined],
    ["update_profile", { products: [{ name: "P", category: "battery", facts: { any: 1 } }] }],
  ])("compliance %s", async (name, args) => {
    const { client, fetchSpy } = await connect(() =>
      createComplianceMcpServer({ baseUrl, apiKey: "tp_test" }),
    );
    const result = await client.callTool({ name, arguments: args });
    await client.close();
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["get_review_status", undefined],
    ["submit_answers", { fieldValues: { weight: 5 }, evidence: { weight: { note: "p. 3" } } }],
  ])("supplier %s", async (name, args) => {
    const { client, fetchSpy } = await connect(() =>
      createSupplierMcpServer({ baseUrl, token: "tok" }),
    );
    const result = await client.callTool({ name, arguments: args });
    await client.close();
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
