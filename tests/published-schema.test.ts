/**
 * The tool schemas as a client receives them, over a real MCP client, so the SDK's
 * own input validation and JSON-Schema conversion are part of what is tested.
 *
 *   - Strict: every tool's input schema and its `args` say `additionalProperties:
 *     false`, and an unknown key is refused rather than silently dropped.
 *   - Described: `action` and `args` carry a description on every tool, and every
 *     tool description ends with an example call (catalogue checks).
 *   - Addressing: a passport is addressed by `id` or `serial` (+ `gtin`) on the base
 *     action; the retired `*_by_serial` names are gone from the published enums but
 *     still route, through the SDK, to the same by-serial endpoint.
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { createMcpServer } from "../src/server.js";
import { buildTools, RETIRED_ACTION_ALIASES } from "../src/tools.js";
import { TracePassClient } from "../src/api-client.js";

/** One captured v1 call: method and path with query. */
interface Captured {
  method: string;
  path: string;
}

/**
 * Connect a real client to the main server, with every v1 call captured and answered 200.
 * @returns the client and the captured calls
 */
async function connect(): Promise<{ client: Client; calls: Captured[] }> {
  const calls: Captured[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    calls.push({ method: init?.method ?? "GET", path: url.pathname + url.search });
    return Promise.resolve(
      new Response(JSON.stringify({ id: "p1" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
  });
  const server = createMcpServer({ baseUrl: "https://app.example", apiKey: "tp_test" });
  const client = new Client({ name: "schema-test", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, calls };
}

/**
 * The text of a tool result.
 * @param r the result
 * @returns the joined text parts
 */
function textOf(r: unknown): string {
  return (((r as { content?: unknown }).content ?? []) as { type: string; text?: string }[])
    .filter((c) => c.type === "text")
    .map((c) => c.text ?? "")
    .join(" ");
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("published input schemas", () => {
  async function listTools(): Promise<Tool[]> {
    const { client } = await connect();
    try {
      return (await client.listTools()).tools;
    } finally {
      await client.close();
    }
  }

  it("are strict at the top level and in args", async () => {
    for (const t of await listTools()) {
      const schema = t.inputSchema as unknown as {
        additionalProperties?: unknown;
        properties: { args: { additionalProperties?: unknown } };
      };
      expect(schema.additionalProperties, t.name).toBe(false);
      expect(schema.properties.args.additionalProperties, t.name).toBe(false);
    }
  });

  it("describe both parameters, and carry the tool's example as JSON Schema `examples`", async () => {
    // Catalogues (VerifyMCP's `hasExamples`: "ships JSON-Schema examples") read the
    // schema keyword, not an "Example:" line in the description, so the example lives
    // only in the schema and the description does not repeat it.
    const byName = new Map(
      buildTools(
        new TracePassClient({ baseUrl: "https://example.invalid", apiKey: "tp_test" }),
      ).map((t) => [t.name, t.example]),
    );
    for (const t of await listTools()) {
      const props = t.inputSchema.properties as Record<string, { description?: string }>;
      expect(props.action?.description, `${t.name}.action`).toBeTruthy();
      expect(props.args?.description, `${t.name}.args`).toBeTruthy();
      const { examples } = t.inputSchema as { examples?: unknown };
      const ex = byName.get(t.name);
      expect(examples, t.name).toEqual([{ action: ex?.action, args: ex?.args }]);
      expect(t.description, t.name).not.toMatch(/\nExample\b/);
    }
  });

  it("list no *_by_serial action", async () => {
    for (const t of await listTools()) {
      const action = (t.inputSchema.properties as Record<string, { enum?: string[] }>).action;
      expect(
        action?.enum?.some((a) => a.endsWith("_by_serial")),
        t.name,
      ).toBe(false);
    }
  });
});

describe("strict input over the wire", () => {
  it("refuses an unknown top-level key", async () => {
    const { client, calls } = await connect();
    const r = await client.callTool({
      name: "tracepass_passports",
      arguments: { action: "get", args: { id: "p1" }, passportId: "p1" },
    });
    await client.close();
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/passportId/);
    expect(calls).toHaveLength(0);
  });

  it("refuses an unknown args key instead of dropping it", async () => {
    const { client, calls } = await connect();
    const r = await client.callTool({
      name: "tracepass_passports",
      arguments: { action: "get", args: { id: "p1", serialNo: "SN-1" } },
    });
    await client.close();
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/serialNo/);
    expect(calls).toHaveLength(0);
  });
});

describe("addressing a passport by id or serial", () => {
  it("get by serial sends the gtin that picks a shared serial", async () => {
    const { client, calls } = await connect();
    await client.callTool({
      name: "tracepass_passports",
      arguments: { action: "get", args: { serial: "SN 1", gtin: "09506000134352" } },
    });
    await client.close();
    expect(calls).toEqual([
      { method: "GET", path: "/api/v1/passports/by-serial/SN%201?gtin=09506000134352" },
    ]);
  });

  it("get by id never sends a gtin", async () => {
    const { client, calls } = await connect();
    await client.callTool({
      name: "tracepass_passports",
      arguments: { action: "get", args: { id: "p1", gtin: "09506000134352" } },
    });
    await client.close();
    expect(calls).toEqual([{ method: "GET", path: "/api/v1/passports/p1" }]);
  });

  it("refuses both id and serial, and neither, without calling the API", async () => {
    const { client, calls } = await connect();
    for (const args of [{ id: "p1", serial: "SN-1" }, {}]) {
      const r = await client.callTool({
        name: "tracepass_passport_lifecycle",
        arguments: { action: "suspend", args },
      });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toMatch(/exactly one of id or serial/);
    }
    await client.close();
    expect(calls).toHaveLength(0);
  });

  it("treats an empty serial as not sent", async () => {
    const { client, calls } = await connect();
    const r = await client.callTool({
      name: "tracepass_passports",
      arguments: { action: "get", args: { id: "p1", serial: "" } },
    });
    await client.close();
    expect(r.isError, textOf(r)).toBeFalsy();
    expect(calls).toEqual([{ method: "GET", path: "/api/v1/passports/p1" }]);
  });

  const ALIAS_CASES: [string, string, Record<string, unknown>, string, string][] = [
    ["tracepass_passports", "get_by_serial", {}, "GET", "/api/v1/passports/by-serial/SN-1?gtin=1"],
    [
      "tracepass_passports",
      "get_condition_flags_by_serial",
      {},
      "GET",
      "/api/v1/passports/by-serial/SN-1/condition-flags?gtin=1",
    ],
    [
      "tracepass_passports",
      "set_condition_flags_by_serial",
      { flags: { hasBMS: true } },
      "PATCH",
      "/api/v1/passports/by-serial/SN-1/condition-flags?gtin=1",
    ],
    [
      "tracepass_passports",
      "capture_measurements_by_serial",
      { measurements: [{ fieldKey: "stateOfHealth", value: 97, measuredAt: "2026-11-30" }] },
      "POST",
      "/api/v1/passports/by-serial/SN-1/measurements?gtin=1",
    ],
    [
      "tracepass_passports",
      "list_measurements_by_serial",
      { limit: 5 },
      "GET",
      "/api/v1/passports/by-serial/SN-1/measurements?limit=5&gtin=1",
    ],
    [
      "tracepass_passport_lifecycle",
      "archive_by_serial",
      { reason: "recycled" },
      "POST",
      "/api/v1/passports/by-serial/SN-1/archive?gtin=1",
    ],
    [
      "tracepass_passports",
      "get_qr_by_serial",
      { format: "svg" },
      "GET",
      "/api/v1/passports/by-serial/SN-1/qr?format=svg&gtin=1",
    ],
    [
      "tracepass_passports",
      "latest_measurements_by_serial",
      {},
      "GET",
      "/api/v1/passports/by-serial/SN-1/measurements/latest?gtin=1",
    ],
    [
      "tracepass_passport_fields",
      "update_by_serial",
      { fieldKey: "manufacturerName", value: "Acme" },
      "PATCH",
      "/api/v1/passports/by-serial/SN-1/fields/manufacturerName?gtin=1",
    ],
    [
      "tracepass_epcis",
      "export_by_serial",
      {},
      "GET",
      "/api/v1/passports/by-serial/SN-1/epcis?gtin=1",
    ],
    [
      "tracepass_passport_lifecycle",
      "suspend_by_serial",
      {},
      "POST",
      "/api/v1/passports/by-serial/SN-1/suspend?gtin=1",
    ],
  ];

  it("has a routing case for every retired action name", () => {
    const covered = new Set(ALIAS_CASES.map(([tool, action]) => `${tool}.${action}`));
    for (const [tool, aliases] of Object.entries(RETIRED_ACTION_ALIASES)) {
      for (const alias of Object.keys(aliases)) expect(covered).toContain(`${tool}.${alias}`);
    }
  });

  it.each(ALIAS_CASES)(
    "the retired %s %s still routes through the SDK",
    async (tool, action, extra, method, path) => {
      const { client, calls } = await connect();
      const r = await client.callTool({
        name: tool,
        arguments: { action, args: { serial: "SN-1", gtin: "1", ...extra } },
      });
      await client.close();
      expect(r.isError, textOf(r)).toBeFalsy();
      expect(calls).toEqual([{ method, path }]);
    },
  );
});

describe("the example in every tool's input schema", () => {
  const tools = buildTools(
    new TracePassClient({ baseUrl: "https://example.invalid", apiKey: "tp_test" }),
  );

  it.each(tools.map((t) => [t.name, t] as const))("%s: runs as one v1 call", async (name, tool) => {
    const { client, calls } = await connect();
    const r = await client.callTool({
      name,
      arguments: { action: tool.example.action, args: tool.example.args },
    });
    await client.close();
    expect(r.isError, textOf(r)).toBeFalsy();
    expect(calls).toHaveLength(1);
  });
});
