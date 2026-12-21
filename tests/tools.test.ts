import { named, asyncStub, actionsOf } from "./helpers.js";
import { describe, it, expect } from "vitest";
import { buildTools } from "../src/tools.js";
import type { TracePassClient } from "../src/api-client.js";

/** What a stubbed client call answers with. */
interface StubReply {
  status: number;
  ok: boolean;
  body: unknown;
}

/**
 * A stub TracePassClient that records the calls the tool handlers
 * make, and returns a canned 200. Lets us assert routing + arg
 * validation without real HTTP.
 * @param overrides replacement answers for `get` or `post`, for tests that need another status
 * @returns the stub client and the list of calls it received
 */
function stubClient(overrides: Partial<Record<"get" | "post", () => Promise<StubReply>>> = {}): {
  client: TracePassClient;
  calls: Array<{ method: string; path: string; body?: unknown; headers?: Record<string, string> }>;
} {
  const calls: Array<{
    method: string;
    path: string;
    body?: unknown;
    headers?: Record<string, string>;
  }> = [];
  const ok = asyncStub(
    (method: string, path: string, body?: unknown, headers?: Record<string, string>): StubReply => {
      calls.push({ method, path, body, headers });
      return { status: 200, ok: true, body: { ok: true } };
    },
  );
  const client = {
    get: (p: string) => ok("GET", p),
    post: (p: string, b?: unknown, h?: Record<string, string>) => ok("POST", p, b, h),
    patch: (p: string, b?: unknown) => ok("PATCH", p, b),
    delete: (p: string) => ok("DELETE", p),
    request: (m: string, p: string, b?: unknown) => ok(m, p, b),
    ...overrides,
  } as unknown as TracePassClient;
  return { client, calls };
}

describe("buildTools — tool surface", () => {
  it("exposes exactly 9 grouped tools", () => {
    const { client } = stubClient();
    const tools = buildTools(client);
    expect(tools.map((t) => t.name).sort()).toEqual([
      "tracepass_access_grants",
      "tracepass_epcis",
      "tracepass_passport_fields",
      "tracepass_passport_lifecycle",
      "tracepass_passport_parties",
      "tracepass_passports",
      "tracepass_products",
      "tracepass_scope",
      "tracepass_templates",
    ]);
  });

  it("the server card (src/http.ts) lists exactly the tools the server registers", async () => {
    // http.ts starts a listener on import, so read its card's tool list from the source.
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../src/http.ts", import.meta.url), "utf8");
    const block = /capabilities:\s*\{\s*tools:\s*\[([^\]]*)\]/.exec(src)?.[1] ?? "";
    const card = [...block.matchAll(/"(tracepass_[a-z_]+)"/g)].map((m) => m[1]).sort();
    const { client } = stubClient();
    expect(card).toEqual(
      buildTools(client)
        .map((t) => t.name)
        .sort(),
    );
  });

  it("every tool has an action enum + an args field in its schema", () => {
    const { client } = stubClient();
    for (const t of buildTools(client)) {
      expect(t.inputSchema.action).toBeDefined();
      expect(t.inputSchema.args).toBeDefined();
    }
  });
});

describe("tracepass_products — action routing", () => {
  function productsTool() {
    const stub = stubClient();
    const tool = named(buildTools(stub.client), "tracepass_products");
    return { tool, calls: stub.calls };
  }

  it("list routes to GET /api/v1/products", async () => {
    const { tool, calls } = productsTool();
    await tool.handler({ action: "list", args: { limit: 10 } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("GET");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/products?limit=10",
    );
  });

  it("get_links routes to GET /api/v1/products/{id}/links with format, limit and cursor", async () => {
    const { tool, calls } = productsTool();
    await tool.handler({
      action: "get_links",
      args: { id: "p1", format: "csv", limit: 5000, cursor: "abc" },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("GET");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/products/p1/links?format=csv&limit=5000&cursor=abc",
    );
  });

  it("get_links without options sends no query string", async () => {
    const { tool, calls } = productsTool();
    await tool.handler({ action: "get_links", args: { id: "p1" } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/products/p1/links",
    );
  });

  it("get_links rejects zip, an oversized limit and a missing id, with no HTTP call", async () => {
    const { tool, calls } = productsTool();
    for (const args of [{ id: "p1", format: "zip" }, { id: "p1", limit: 5001 }, {}]) {
      const r = await tool.handler({ action: "get_links", args });
      expect(r.isError).toBe(true);
    }
    expect(calls).toHaveLength(0);
  });

  it("get_model_qr routes to GET /api/v1/products/{id}/links/model-qr with format and gtin", async () => {
    const { tool, calls } = productsTool();
    await tool.handler({
      action: "get_model_qr",
      args: { id: "p1", format: "png", gtin: "09506000134369" },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("GET");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/products/p1/links/model-qr?format=png&gtin=09506000134369",
    );
  });

  it("get_model_qr rejects a gtin that is not 14 digits, with no HTTP call", async () => {
    const { tool, calls } = productsTool();
    const r = await tool.handler({
      action: "get_model_qr",
      args: { id: "p1", gtin: "9506000134369" },
    });
    expect(r.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("get routes to GET /api/v1/products/{id}", async () => {
    const { tool, calls } = productsTool();
    await tool.handler({ action: "get", args: { id: "p1" } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/products/p1",
    );
  });

  it("create POSTs the product body", async () => {
    const { tool, calls } = productsTool();
    await tool.handler({
      action: "create",
      args: { name: "Cell", model: "X", category: "battery" },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("POST");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({
      name: "Cell",
      category: "battery",
    });
  });

  it("create with missing required args returns an isError result, no HTTP call", async () => {
    const { tool, calls } = productsTool();
    const r = await tool.handler({ action: "create", args: { name: "Cell" } });
    expect(r.isError).toBe(true);
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(
      /Invalid args/,
    );
    expect(calls).toHaveLength(0);
  });

  it("an unknown action returns an isError result", async () => {
    const { tool } = productsTool();
    const r = await tool.handler({ action: "frobnicate", args: {} });
    expect(r.isError).toBe(true);
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(
      /Unknown action/,
    );
  });

  it("archive returns the moved-to error naming the new tool", async () => {
    const { tool, calls } = productsTool();
    const r = await tool.handler({ action: "archive", args: { id: "p1" } });
    expect(r.isError).toBe(true);
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(
      /tracepass_passport_lifecycle/,
    );
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(
      /1\.24\.0/,
    );
    expect(calls).toHaveLength(0);
  });
});

describe("tracepass_passports — create + lifecycle actions", () => {
  function passportsTool() {
    const stub = stubClient();
    const tool = named(buildTools(stub.client), "tracepass_passports");
    return { tool, calls: stub.calls };
  }

  // ── legacy GS1 path (backward-compat) ──
  it("create builds the gs1 nested body when legacy gtin+serialNumber provided", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({
      action: "create",
      args: { productId: "p1", gtin: "09506000134369", serialNumber: "SN-1" },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({
      productId: "p1",
      gs1: { gtin: "09506000134369", serialNumber: "SN-1" },
    });
    // identifier must NOT be present on the legacy path
    expect(
      ((calls[0] ?? expect.unreachable("calls[0] is missing")).body as Record<string, unknown>)
        .identifier,
    ).toBeUndefined();
  });

  it("create sends no confirmOverage: a draft takes no plan slot", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({
      action: "create",
      args: { productId: "p1", gtin: "1", serialNumber: "s", confirmOverage: true },
    });
    expect(
      ((calls[0] ?? expect.unreachable("calls[0] is missing")).body as Record<string, unknown>)
        .confirmOverage,
    ).toBeUndefined();
  });

  it("no tool description calls passport create billable", () => {
    const passports = named(buildTools(stubClient().client), "tracepass_passports");
    expect(passports.description).not.toMatch(/BILLABLE|confirmOverage/);
    expect(passports.description).toMatch(/DRAFT passport/);
  });

  // ── battery measurements (living record) ──
  it("capture_measurements posts the measurements to the passport", async () => {
    const { tool, calls } = passportsTool();
    const measurements = [
      {
        fieldKey: "stateOfHealth",
        value: 96.4,
        measuredAt: "2027-03-01T06:00:00Z",
        externalId: "m1",
      },
    ];
    await tool.handler({ action: "capture_measurements", args: { id: "p1", measurements } });
    expect(calls[0]).toMatchObject({
      method: "POST",
      path: "/api/v1/passports/p1/measurements",
      body: { measurements },
    });
  });

  it("capture_measurements_by_serial carries the gtin disambiguator", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({
      action: "capture_measurements_by_serial",
      args: {
        serial: "SN 1",
        gtin: "09506000134369",
        measurements: [
          { fieldKey: "stateOfHealth", value: 90, measuredAt: "2027-03-01T06:00:00Z" },
        ],
      },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/by-serial/SN%201/measurements?gtin=09506000134369",
    );
  });

  it("capture_measurements refuses an empty or oversized batch before calling the API", async () => {
    const { tool, calls } = passportsTool();
    const r = await tool.handler({
      action: "capture_measurements",
      args: { id: "p1", measurements: [] },
    });
    expect(r.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("list_measurements passes filters as query parameters", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({
      action: "list_measurements",
      args: { id: "p1", fieldKey: "stateOfHealth", limit: 10 },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toMatch(
      /^\/api\/v1\/passports\/p1\/measurements\?/,
    );
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toContain(
      "fieldKey=stateOfHealth",
    );
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toContain("limit=10");
  });

  it("latest_measurements reads the latest endpoint", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({ action: "latest_measurements", args: { id: "p1" } });
    expect(calls[0]).toMatchObject({
      method: "GET",
      path: "/api/v1/passports/p1/measurements/latest",
    });
  });

  // ── battery lineage (Art. 77(7)) ──
  it("create forwards a lineage block", async () => {
    const { tool, calls } = passportsTool();
    const lineage = {
      predecessors: [{ internalPassportId: "6650a1b2c3d4e5f6a7b8c9d0", trigger: "repurposing" }],
    };
    await tool.handler({
      action: "create",
      args: { productId: "p1", gtin: "09506000134369", serialNumber: "SN-2", lineage },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({ lineage });
  });

  it("create rejects a predecessor with neither identifier nor internalPassportId", async () => {
    const { tool, calls } = passportsTool();
    const r = await tool.handler({
      action: "create",
      args: {
        productId: "p1",
        gtin: "1",
        serialNumber: "s",
        lineage: { predecessors: [{ trigger: "repurposing" }] },
      },
    });
    expect(r.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("create sends no lineage key when none is given", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({
      action: "create",
      args: { productId: "p1", gtin: "1", serialNumber: "s" },
    });
    expect(
      ((calls[0] ?? expect.unreachable("calls[0] is missing")).body as Record<string, unknown>)
        .lineage,
    ).toBeUndefined();
  });

  // ── EN 18219 identifier paths ──
  it("create with identifier gs1 sends identifier (not legacy gs1 block)", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({
      action: "create",
      args: {
        productId: "p1",
        identifier: { scheme: "gs1", gtin: "09506000134369", serialNumber: "SN-1" },
      },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({
      productId: "p1",
      identifier: { scheme: "gs1", gtin: "09506000134369", serialNumber: "SN-1" },
    });
    expect(
      ((calls[0] ?? expect.unreachable("calls[0] is missing")).body as Record<string, unknown>).gs1,
    ).toBeUndefined();
  });

  it("create with identifier iso15459 sends identifier block", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({
      action: "create",
      args: {
        productId: "p2",
        identifier: {
          scheme: "iso15459",
          issuingAgencyCode: "MFR",
          primaryId: "1234567890",
          raw: "MFR1234567890",
        },
      },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({
      productId: "p2",
      identifier: { scheme: "iso15459", issuingAgencyCode: "MFR", primaryId: "1234567890" },
    });
  });

  it("create with identifier iec61406 sends identifier block", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({
      action: "create",
      args: {
        productId: "p3",
        identifier: { scheme: "iec61406", uri: "https://id.example.com/product/42" },
      },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({
      identifier: { scheme: "iec61406", uri: "https://id.example.com/product/42" },
    });
  });

  it("create with identifier did sends identifier block", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({
      action: "create",
      args: {
        productId: "p4",
        identifier: { scheme: "did", did: "did:example:123abc", method: "example" },
      },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({
      identifier: { scheme: "did", did: "did:example:123abc", method: "example" },
    });
  });

  it("create with identifier doi sends identifier block including granularity", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({
      action: "create",
      args: {
        productId: "p5",
        identifier: { scheme: "doi", doi: "10.1234/example", granularity: "item" },
      },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({
      identifier: { scheme: "doi", doi: "10.1234/example", granularity: "item" },
    });
  });

  it("create with identifier doi without granularity returns a validation error (EN 18219 §5.6.2(b))", async () => {
    const { tool, calls } = passportsTool();
    const r = await tool.handler({
      action: "create",
      args: {
        productId: "p5",
        identifier: { scheme: "doi", doi: "10.1234/example" },
      },
    });
    expect(r.isError).toBe(true);
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(
      /Invalid args/,
    );
    expect(calls).toHaveLength(0);
  });

  it("create with identifier doi accepts all three granularity values", async () => {
    const { tool, calls } = passportsTool();
    for (const granularity of ["model", "batch", "item"] as const) {
      calls.length = 0;
      const r = await tool.handler({
        action: "create",
        args: {
          productId: "p5",
          identifier: { scheme: "doi", doi: "10.1234/example", granularity },
        },
      });
      expect(r.isError).toBeFalsy();
      expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({
        identifier: { granularity },
      });
    }
  });

  it("create with identifier doi passes a prefixed DOI through for the platform to strip", async () => {
    const { tool, calls } = passportsTool();
    for (const doi of [
      "https://doi.org/10.1234/example",
      "doi:10.1234/example",
      "https://dx.doi.org/10.1234/example",
    ]) {
      calls.length = 0;
      const r = await tool.handler({
        action: "create",
        args: { productId: "p5", identifier: { scheme: "doi", doi, granularity: "model" } },
      });
      expect(r.isError).toBeFalsy();
      expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({
        identifier: { doi },
      });
    }
    const bad = await tool.handler({
      action: "create",
      args: {
        productId: "p5",
        identifier: { scheme: "doi", doi: "https://example.com/10.1234/x", granularity: "model" },
      },
    });
    expect(bad.isError).toBe(true);
  });

  it("create without identifier AND without gtin/serialNumber returns an error", async () => {
    const { tool, calls } = passportsTool();
    const r = await tool.handler({ action: "create", args: { productId: "p1" } });
    expect(r.isError).toBe(true);
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(
      /Invalid args/,
    );
    expect(calls).toHaveLength(0);
  });

  it("create with identifier with unknown scheme returns an error", async () => {
    const { tool, calls } = passportsTool();
    const r = await tool.handler({
      action: "create",
      args: { productId: "p1", identifier: { scheme: "rfid", code: "ABCDEF" } },
    });
    expect(r.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("the passports action enum no longer contains lifecycle actions", () => {
    const { tool } = passportsTool();
    const action = tool.inputSchema.action as unknown as {
      safeParse: (v: unknown) => { success: boolean };
    };
    for (const moved of [
      "archive",
      "archive_by_serial",
      "suspend",
      "suspend_by_serial",
      "place_on_market",
    ]) {
      expect(action.safeParse(moved).success, `${moved} should not be in passports`).toBe(false);
    }
  });

  it("each moved action name on passports returns the moved-to error", async () => {
    const { tool, calls } = passportsTool();
    for (const moved of [
      "archive",
      "archive_by_serial",
      "suspend",
      "suspend_by_serial",
      "place_on_market",
    ]) {
      calls.length = 0;
      const r = await tool.handler({ action: moved, args: { id: "x1", serial: "SN-1" } });
      expect(r.isError, moved).toBe(true);
      expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text, moved).toMatch(
        /tracepass_passport_lifecycle/,
      );
      expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text, moved).toMatch(
        /1\.24\.0/,
      );
      expect(calls, moved).toHaveLength(0);
    }
  });

  it("compliance routes to a read of the compliance endpoint", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({ action: "compliance", args: { id: "x1" } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/x1/compliance",
    );
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("GET");
  });

  it("get_by_serial URL-encodes the serial", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({ action: "get_by_serial", args: { serial: "LOT 1/A" } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toContain("LOT%201%2FA");
  });

  it("archive_by_serial on passports returns the moved-to error (not a routing test)", async () => {
    const { tool, calls } = passportsTool();
    const r = await tool.handler({ action: "archive_by_serial", args: { serial: "SN-1" } });
    expect(r.isError).toBe(true);
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(
      /tracepass_passport_lifecycle/,
    );
    expect(calls).toHaveLength(0);
  });

  it("suspend_by_serial on passports returns the moved-to error (not a routing test)", async () => {
    const { tool, calls } = passportsTool();
    const r = await tool.handler({
      action: "suspend_by_serial",
      args: { serial: "SN-1", gtin: "09506000134369" },
    });
    expect(r.isError).toBe(true);
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(
      /tracepass_passport_lifecycle/,
    );
    expect(calls).toHaveLength(0);
  });

  it("get_qr_by_serial GETs the by-serial qr endpoint with format + gtin", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({
      action: "get_qr_by_serial",
      args: { serial: "SN-1", format: "png", gtin: "09506000134369" },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/by-serial/SN-1/qr?format=png&gtin=09506000134369",
    );
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("GET");
  });

  it("list_snapshots GETs the snapshot list with pagination", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({ action: "list_snapshots", args: { id: "abc123", page: 2, limit: 10 } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("GET");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/abc123/snapshots?page=2&limit=10",
    );
  });

  it("get_qr passes symbology=datamatrix through (EN 18220)", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({
      action: "get_qr",
      args: { id: "abc123", format: "png", symbology: "datamatrix" },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/abc123/qr?format=png&symbology=datamatrix",
    );
  });

  it("get_qr rejects a symbology the API does not accept, with no HTTP call", async () => {
    const { tool, calls } = passportsTool();
    const r = await tool.handler({ action: "get_qr", args: { id: "abc123", symbology: "ean13" } });
    expect(r.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("list_snapshots passes `at` for a point-in-time read (EN 18221)", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({
      action: "list_snapshots",
      args: { id: "abc123", at: "2026-09-29T12:00:00Z" },
    });
    expect(decodeURIComponent((calls[0] ?? expect.unreachable("calls[0] is missing")).path)).toBe(
      "/api/v1/passports/abc123/snapshots?at=2026-09-29T12:00:00Z",
    );
  });

  it("list_snapshots without pagination omits query params", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({ action: "list_snapshots", args: { id: "abc123" } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/abc123/snapshots",
    );
  });

  it("list_snapshots missing id returns isError, no HTTP call", async () => {
    const { tool, calls } = passportsTool();
    const r = await tool.handler({ action: "list_snapshots", args: {} });
    expect(r.isError).toBe(true);
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(
      /Invalid args/,
    );
    expect(calls).toHaveLength(0);
  });

  it("get_snapshot GETs the specific snapshot", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({ action: "get_snapshot", args: { id: "abc123", snapshotId: "snap456" } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("GET");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/abc123/snapshots/snap456",
    );
  });

  it("get_snapshot missing snapshotId returns isError, no HTTP call", async () => {
    const { tool, calls } = passportsTool();
    const r = await tool.handler({ action: "get_snapshot", args: { id: "abc123" } });
    expect(r.isError).toBe(true);
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(
      /Invalid args/,
    );
    expect(calls).toHaveLength(0);
  });

  it("get_snapshot URL-encodes ids with special chars", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({ action: "get_snapshot", args: { id: "abc/xyz", snapshotId: "snap 1" } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/abc%2Fxyz/snapshots/snap%201",
    );
  });

  // ── condition flags ──
  it("get_condition_flags GETs the condition-flags endpoint by id", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({ action: "get_condition_flags", args: { id: "p1" } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("GET");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/p1/condition-flags",
    );
  });

  it("get_condition_flags missing id returns isError, no HTTP call", async () => {
    const { tool, calls } = passportsTool();
    const r = await tool.handler({ action: "get_condition_flags", args: {} });
    expect(r.isError).toBe(true);
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(
      /Invalid args/,
    );
    expect(calls).toHaveLength(0);
  });

  it("get_condition_flags_by_serial GETs the by-serial condition-flags endpoint", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({ action: "get_condition_flags_by_serial", args: { serial: "SN-1" } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("GET");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/by-serial/SN-1/condition-flags",
    );
  });

  it("get_condition_flags_by_serial passes gtin disambiguator as query param", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({
      action: "get_condition_flags_by_serial",
      args: { serial: "SN-1", gtin: "04012345678901" },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/by-serial/SN-1/condition-flags?gtin=04012345678901",
    );
  });

  it("set_condition_flags PATCHes the condition-flags endpoint with the flags body", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({
      action: "set_condition_flags",
      args: { id: "p1", flags: { hasBMS: true, rechargeable: false } },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("PATCH");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/p1/condition-flags",
    );
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({
      hasBMS: true,
      rechargeable: false,
    });
  });

  it("set_condition_flags supports null (clear) values", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({
      action: "set_condition_flags",
      args: { id: "p1", flags: { hasBMS: null } },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({
      hasBMS: null,
    });
  });

  it("set_condition_flags missing id returns isError, no HTTP call", async () => {
    const { tool, calls } = passportsTool();
    const r = await tool.handler({
      action: "set_condition_flags",
      args: { flags: { hasBMS: true } },
    });
    expect(r.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("set_condition_flags missing flags returns isError, no HTTP call", async () => {
    const { tool, calls } = passportsTool();
    const r = await tool.handler({ action: "set_condition_flags", args: { id: "p1" } });
    expect(r.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("set_condition_flags_by_serial PATCHes the by-serial endpoint with flags", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({
      action: "set_condition_flags_by_serial",
      args: { serial: "SN-1", flags: { isStationaryBess: true } },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("PATCH");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/by-serial/SN-1/condition-flags",
    );
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({
      isStationaryBess: true,
    });
  });

  it("set_condition_flags_by_serial passes gtin disambiguator as query param", async () => {
    const { tool, calls } = passportsTool();
    await tool.handler({
      action: "set_condition_flags_by_serial",
      args: { serial: "SN-1", gtin: "04012345678901", flags: { hasBMS: true } },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/by-serial/SN-1/condition-flags?gtin=04012345678901",
    );
  });
});

describe("tracepass_passport_lifecycle — tool surface and routing", () => {
  function lifecycleTool() {
    const stub = stubClient();
    const tool = named(buildTools(stub.client), "tracepass_passport_lifecycle");
    return { tool, calls: stub.calls };
  }

  // (a) tool surface
  it("publishes exactly the six lifecycle actions (suspend and archive also take a serial)", () => {
    const { tool } = lifecycleTool();
    expect([...actionsOf(tool)].sort()).toEqual([
      "archive",
      "archive_product",
      "place_on_market",
      "record_registration",
      "suspend",
      "undo_registration",
    ]);
  });

  it("is marked destructive and not read-only", () => {
    const { tool } = lifecycleTool();
    expect(tool.annotations.destructiveHint).toBe(true);
    expect(tool.annotations.readOnlyHint).toBe(false);
    expect(tool.annotations.openWorldHint).toBe(false);
  });

  it("description starts with a WARNING about irreversible actions", () => {
    const { tool } = lifecycleTool();
    expect(tool.description).toMatch(/^WARNING:/);
    expect(tool.description).toMatch(/confirm with the user/);
    expect(tool.description).toMatch(/suspend.*reversible|reversible.*suspend/i);
  });

  // (b) passports and products no longer list the moved actions
  it("tracepass_passports action enum no longer contains the moved actions", () => {
    const stub = stubClient();
    const passports = named(buildTools(stub.client), "tracepass_passports");
    const opts = actionsOf(passports);
    for (const moved of [
      "archive",
      "archive_by_serial",
      "suspend",
      "suspend_by_serial",
      "place_on_market",
    ]) {
      expect(opts, `passports.${moved}`).not.toContain(moved);
    }
  });

  it("tracepass_products action enum no longer contains archive", () => {
    const stub = stubClient();
    const products = named(buildTools(stub.client), "tracepass_products");
    const opts = actionsOf(products);
    expect(opts).not.toContain("archive");
  });

  // (c) moved action names on old tools return the specific error
  it("each moved name on tracepass_passports returns the moved-to error", async () => {
    const stub = stubClient();
    const passports = named(buildTools(stub.client), "tracepass_passports");
    for (const moved of [
      "archive",
      "archive_by_serial",
      "suspend",
      "suspend_by_serial",
      "place_on_market",
    ]) {
      const r = await passports.handler({ action: moved, args: { id: "x1", serial: "SN-1" } });
      expect(r.isError, moved).toBe(true);
      expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text, moved).toMatch(
        /tracepass_passport_lifecycle/,
      );
      expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text, moved).toMatch(
        /1\.24\.0/,
      );
    }
  });

  it("archive on tracepass_products returns the moved-to error", async () => {
    const stub = stubClient();
    const products = named(buildTools(stub.client), "tracepass_products");
    const r = await products.handler({ action: "archive", args: { id: "p1" } });
    expect(r.isError).toBe(true);
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(
      /tracepass_passport_lifecycle/,
    );
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(
      /1\.24\.0/,
    );
  });

  // (d) each new action hits the same endpoint/method/body as before
  it("place_on_market POSTs to the place-on-market endpoint with no body", async () => {
    const { tool, calls } = lifecycleTool();
    await tool.handler({ action: "place_on_market", args: { id: "6650b2c3d4e5f6a7b8c9d0e1" } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("POST");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/6650b2c3d4e5f6a7b8c9d0e1/place-on-market",
    );
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toBeUndefined();
  });

  it("place_on_market without an id is refused with no HTTP call", async () => {
    const { tool, calls } = lifecycleTool();
    const r = await tool.handler({ action: "place_on_market", args: {} });
    expect(r.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("place_on_market description warns it is a legal act and is ASYNCHRONOUS", () => {
    const { tool } = lifecycleTool();
    expect(tool.description).toMatch(/place_on_market[^\n]*confirm with the user first/);
    expect(tool.description).toMatch(/place_on_market[^\n]*ASYNCHRONOUS/);
    // The 409 codes (registry_host_not_allowed, …) live in the reference resource;
    // tools-list-size.test.ts checks they are there.
    expect(tool.description).toMatch(
      /place_on_market[^\n]*409 codes: resource tracepass:\/\/reference\/lifecycle/,
    );
  });

  it("suspend POSTs to the suspend endpoint", async () => {
    const { tool, calls } = lifecycleTool();
    await tool.handler({ action: "suspend", args: { id: "p1" } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("POST");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/p1/suspend",
    );
  });

  it("suspend_by_serial passes the gtin disambiguator as a query param", async () => {
    const { tool, calls } = lifecycleTool();
    await tool.handler({
      action: "suspend_by_serial",
      args: { serial: "SN-1", gtin: "09506000134369" },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/by-serial/SN-1/suspend?gtin=09506000134369",
    );
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("POST");
  });

  it("archive routes to the archive endpoint", async () => {
    const { tool, calls } = lifecycleTool();
    await tool.handler({ action: "archive", args: { id: "x1" } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/x1/archive",
    );
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("POST");
  });

  it("archive sends the battery end reason as the JSON body", async () => {
    const { tool, calls } = lifecycleTool();
    const r = await tool.handler({ action: "archive", args: { id: "x1", reason: "recycled" } });
    expect(r.isError).toBeFalsy();
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/x1/archive",
    );
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toEqual({
      reason: "recycled",
    });
  });

  it("archive_by_serial sends the reason as the JSON body, gtin stays in the query", async () => {
    const { tool, calls } = lifecycleTool();
    await tool.handler({
      action: "archive_by_serial",
      args: { serial: "SN-1", gtin: "09506000134369", reason: "never_placed" },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/by-serial/SN-1/archive?gtin=09506000134369",
    );
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toEqual({
      reason: "never_placed",
    });
  });

  it("archive without a reason sends no body (non-battery passports need none)", async () => {
    const { tool, calls } = lifecycleTool();
    await tool.handler({ action: "archive", args: { id: "x1" } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toBeUndefined();
  });

  it("archive rejects a reason outside the closed set before calling the API", async () => {
    const { tool, calls } = lifecycleTool();
    const r = await tool.handler({
      action: "archive_by_serial",
      args: { serial: "SN-1", reason: "sold" },
    });
    expect(r.isError).toBe(true);
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(/reason/);
    expect(calls).toHaveLength(0);
  });

  it("the lifecycle inputSchema advertises the archive reason enum", () => {
    const { tool } = lifecycleTool();
    const args = tool.inputSchema.args as unknown as {
      unwrap: () => { shape: Record<string, unknown> };
    };
    const reason = args.unwrap().shape.reason as
      { safeParse: (v: unknown) => { success: boolean } } | undefined;
    if (reason === undefined) expect.unreachable("the reason argument is not declared");
    expect(reason.safeParse("duplicate_or_error").success).toBe(true);
    expect(reason.safeParse("sold").success).toBe(false);
  });

  it("archive_by_serial routes to the by-serial archive endpoint", async () => {
    const { tool, calls } = lifecycleTool();
    await tool.handler({ action: "archive_by_serial", args: { serial: "SN-1" } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/by-serial/SN-1/archive",
    );
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("POST");
  });

  it("archive_product POSTs to the product archive endpoint", async () => {
    const { tool, calls } = lifecycleTool();
    await tool.handler({ action: "archive_product", args: { id: "prod1" } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("POST");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/products/prod1/archive",
    );
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toBeUndefined();
  });

  it("archive_product description says it archives a PRODUCT and is reversible", () => {
    const { tool } = lifecycleTool();
    expect(tool.description).toMatch(/archive_product[^\n]*PRODUCT/);
    expect(tool.description).toMatch(/archive_product[^\n]*[Rr]eversible/);
    expect(tool.description).toMatch(/archive_product[^\n]*409/);
  });

  it("archive_product without an id is refused with no HTTP call", async () => {
    const { tool, calls } = lifecycleTool();
    const r = await tool.handler({ action: "archive_product", args: {} });
    expect(r.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });
});

describe("tracepass_passport_fields — actions", () => {
  function fieldsTool() {
    const stub = stubClient();
    const tool = named(buildTools(stub.client), "tracepass_passport_fields");
    return { tool, calls: stub.calls };
  }

  it("update PATCHes the by-id field endpoint", async () => {
    const { tool, calls } = fieldsTool();
    await tool.handler({ action: "update", args: { id: "p1", fieldKey: "weight", value: 12 } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/p1/fields/weight",
    );
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("PATCH");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toEqual({ value: 12 });
  });

  it("update_by_serial PATCHes the by-serial field endpoint with gtin", async () => {
    const { tool, calls } = fieldsTool();
    await tool.handler({
      action: "update_by_serial",
      args: { serial: "SN-1", fieldKey: "weight", value: 12, gtin: "09506000134369" },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/by-serial/SN-1/fields/weight?gtin=09506000134369",
    );
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("PATCH");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toEqual({ value: 12 });
  });

  it("refuses a field update with no value on both actions, without calling the API", async () => {
    const { tool, calls } = fieldsTool();
    const byId = await tool.handler({ action: "update", args: { id: "p1", fieldKey: "weight" } });
    const bySerial = await tool.handler({
      action: "update_by_serial",
      args: { serial: "SN-1", fieldKey: "weight" },
    });
    for (const r of [byId, bySerial]) {
      expect(r.isError).toBe(true);
      expect(JSON.stringify(r.content)).toContain(
        "value is required (pass null to clear the field",
      );
    }
    expect(calls).toHaveLength(0);
  });

  it("sends notApplicable with its reason instead of a value, on both actions", async () => {
    const { tool, calls } = fieldsTool();
    const reason = "The product contains no battery.";
    await tool.handler({
      action: "update",
      args: { id: "p1", fieldKey: "weight", notApplicable: true, reason },
    });
    await tool.handler({
      action: "update_by_serial",
      args: { serial: "SN-1", fieldKey: "weight", notApplicable: false },
    });
    expect(calls.map((c) => c.body)).toEqual([
      { notApplicable: true, reason },
      { notApplicable: false },
    ]);
  });

  it("refuses notApplicable with a value, or without a reason, without calling the API", async () => {
    const { tool, calls } = fieldsTool();
    const both = await tool.handler({
      action: "update",
      args: { id: "p1", fieldKey: "weight", value: 3, notApplicable: true, reason: "x".repeat(12) },
    });
    const noReason = await tool.handler({
      action: "update",
      args: { id: "p1", fieldKey: "weight", notApplicable: true },
    });
    expect(both.isError).toBe(true);
    expect(noReason.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("sends value: null to clear a field", async () => {
    const { tool, calls } = fieldsTool();
    await tool.handler({ action: "update", args: { id: "p1", fieldKey: "weight", value: null } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toEqual({ value: null });
  });

  it("passes a declared source through on both actions", async () => {
    const { tool, calls } = fieldsTool();
    await tool.handler({
      action: "update",
      args: { id: "p1", fieldKey: "weight", value: 12, source: "ai_suggested" },
    });
    await tool.handler({
      action: "update_by_serial",
      args: { serial: "SN-1", fieldKey: "weight", value: 12, source: "manual" },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toEqual({
      value: 12,
      source: "ai_suggested",
    });
    expect((calls[1] ?? expect.unreachable("calls[1] is missing")).body).toEqual({
      value: 12,
      source: "manual",
    });
  });

  it("rejects an origin the platform reserves, without calling the API", async () => {
    for (const source of ["ai_approved", "system", "company", "supplier"]) {
      const { tool, calls } = fieldsTool();
      const res = await tool.handler({
        action: "update",
        args: { id: "p1", fieldKey: "weight", value: 12, source },
      });
      expect(res.isError, source).toBe(true);
      expect(calls).toHaveLength(0);
    }
  });
});

describe("tracepass_epcis — actions", () => {
  function epcisTool() {
    const stub = stubClient();
    const tool = named(buildTools(stub.client), "tracepass_epcis");
    return { tool, calls: stub.calls };
  }

  it("export routes to the per-passport epcis endpoint", async () => {
    const { tool, calls } = epcisTool();
    await tool.handler({ action: "export", args: { id: "p1" } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/p1/epcis",
    );
  });

  it("export_by_serial routes to the by-serial epcis endpoint (with optional gtin)", async () => {
    const { tool, calls } = epcisTool();
    await tool.handler({
      action: "export_by_serial",
      args: { serial: "SN-1", gtin: "09506000134369" },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/by-serial/SN-1/epcis?gtin=09506000134369",
    );
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("GET");
  });

  it("capture POSTs the events payload", async () => {
    const { tool, calls } = epcisTool();
    const events = { type: "EPCISDocument" };
    await tool.handler({ action: "capture", args: { events } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/epcis/capture",
    );
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toEqual(events);
  });

  it("capture sends no error-behaviour header by default (the API's rollback)", async () => {
    const { tool, calls } = epcisTool();
    await tool.handler({ action: "capture", args: { events: {} } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).headers).toEqual({});
  });

  it("capture passes errorBehaviour as GS1-Capture-Error-Behaviour", async () => {
    const { tool, calls } = epcisTool();
    await tool.handler({ action: "capture", args: { events: {}, errorBehaviour: "proceed" } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).headers).toEqual({
      "GS1-Capture-Error-Behaviour": "proceed",
    });
  });

  it("capture refuses an errorBehaviour the API does not accept", async () => {
    const { tool, calls } = epcisTool();
    const result = await tool.handler({
      action: "capture",
      args: { events: {}, errorBehaviour: "ignore" },
    });
    expect(result.isError).toBe(true);
    expect(calls).toEqual([]);
  });

  it("query forwards the EPCIS query params", async () => {
    const { tool, calls } = epcisTool();
    await tool.handler({ action: "query", args: { params: { EQ_bizStep: "shipping" } } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/epcis/events?EQ_bizStep=shipping",
    );
  });
});

describe("tracepass_passport_parties — set action routing and identifier validation", () => {
  function partiesTool() {
    const stub = stubClient();
    const tool = named(buildTools(stub.client), "tracepass_passport_parties");
    return { tool, calls: stub.calls };
  }

  it("set PATCHes the party endpoint with basic fields", async () => {
    const { tool, calls } = partiesTool();
    await tool.handler({
      action: "set",
      args: { id: "pass1", role: "manufacturer", legalName: "Acme GmbH", gln: "4012345678901" },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("PATCH");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/pass1/parties/manufacturer",
    );
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({
      legalName: "Acme GmbH",
      gln: "4012345678901",
    });
  });

  it("set forwards url, tradeName, postalAddress and email to the PATCH body", async () => {
    const { tool, calls } = partiesTool();
    await tool.handler({
      action: "set",
      args: {
        id: "pass3",
        role: "importer",
        legalName: "Importer SRL",
        gln: "4012345678901",
        url: "https://importer.example",
        tradeName: "Importer",
        postalAddress: "Via Roma 1, 00100 Roma, Italy",
        email: "compliance@importer.example",
      },
    });
    // Revert: the strict party schema strips fields it does not list
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({
      url: "https://importer.example",
      tradeName: "Importer",
      postalAddress: "Via Roma 1, 00100 Roma, Italy",
      email: "compliance@importer.example",
    });
  });

  it("set forwards operatorIdentifier iso6523 to the PATCH body", async () => {
    const { tool, calls } = partiesTool();
    await tool.handler({
      action: "set",
      args: {
        id: "pass2",
        role: "importer",
        legalName: "Importer SRL",
        operatorIdentifier: { scheme: "iso6523", icd: "0199", value: "529900T8BM49AURSDO55" },
      },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({
      legalName: "Importer SRL",
      operatorIdentifier: { scheme: "iso6523", icd: "0199", value: "529900T8BM49AURSDO55" },
    });
    expect(calls).toHaveLength(1);
  });

  it("set forwards operatorIdentifier gln to the PATCH body", async () => {
    const { tool, calls } = partiesTool();
    await tool.handler({
      action: "set",
      args: {
        id: "pass3",
        role: "recycler",
        legalName: "Recycler AG",
        operatorIdentifier: { scheme: "gln", gln: "4012345678901" },
      },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({
      operatorIdentifier: { scheme: "gln", gln: "4012345678901" },
    });
  });

  it("set forwards operatorIdentifier did to the PATCH body", async () => {
    const { tool, calls } = partiesTool();
    await tool.handler({
      action: "set",
      args: {
        id: "pass4",
        role: "distributor",
        legalName: "Distributor Ltd",
        legacyOperatorId: "X123",
        operatorIdentifier: { scheme: "did", did: "did:web:example.com" },
      },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({
      operatorIdentifier: { scheme: "did", did: "did:web:example.com" },
    });
  });

  it("set forwards operatorIdentifier doi to the PATCH body", async () => {
    const { tool, calls } = partiesTool();
    await tool.handler({
      action: "set",
      args: {
        id: "pass5",
        role: "recycler",
        legalName: "DOI Corp",
        legacyOperatorId: "DOI-1",
        operatorIdentifier: { scheme: "doi", doi: "10.1234/example" },
      },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({
      operatorIdentifier: { scheme: "doi", doi: "10.1234/example" },
    });
  });

  it("set forwards facilityIdentifier gln with extension to the PATCH body", async () => {
    const { tool, calls } = partiesTool();
    await tool.handler({
      action: "set",
      args: {
        id: "pass6",
        role: "manufacturer",
        legalName: "Plant Corp",
        gln: "4012345678901",
        facilityIdentifier: { scheme: "gln", gln: "4012345678901", extension: "1" },
      },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({
      facilityIdentifier: { scheme: "gln", gln: "4012345678901", extension: "1" },
    });
  });

  it("operatorIdentifier with invalid ICD (not 4 digits) is rejected client-side", async () => {
    const { tool, calls } = partiesTool();
    const r = await tool.handler({
      action: "set",
      args: {
        id: "pass7",
        role: "manufacturer",
        legalName: "Acme",
        operatorIdentifier: { scheme: "iso6523", icd: "199", value: "abc" },
      },
    });
    expect(r.isError).toBe(true);
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(
      /Invalid args/,
    );
    expect(calls).toHaveLength(0);
  });

  it("operatorIdentifier with invalid GLN (not 13 digits) is rejected client-side", async () => {
    const { tool, calls } = partiesTool();
    const r = await tool.handler({
      action: "set",
      args: {
        id: "pass8",
        role: "manufacturer",
        legalName: "Acme",
        operatorIdentifier: { scheme: "gln", gln: "12345" },
      },
    });
    expect(r.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("operatorIdentifier with invalid DID syntax is rejected client-side", async () => {
    const { tool, calls } = partiesTool();
    const r = await tool.handler({
      action: "set",
      args: {
        id: "pass9",
        role: "manufacturer",
        legalName: "Acme",
        operatorIdentifier: { scheme: "did", did: "not-a-did" },
      },
    });
    expect(r.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("operatorIdentifier with unknown scheme is rejected client-side", async () => {
    const { tool, calls } = partiesTool();
    const r = await tool.handler({
      action: "set",
      args: {
        id: "pass10",
        role: "manufacturer",
        legalName: "Acme",
        operatorIdentifier: { scheme: "rfid", code: "ABCDEF" },
      },
    });
    expect(r.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("operatorIdentifier did with uppercase method is rejected (W3C DID Core: method must be lowercase)", async () => {
    const { tool, calls } = partiesTool();
    const r = await tool.handler({
      action: "set",
      args: {
        id: "pass-did-upper",
        role: "manufacturer",
        legalName: "Acme",
        operatorIdentifier: { scheme: "did", did: "did:WEB:example.com" },
      },
    });
    expect(r.isError).toBe(true);
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(
      /Invalid args/,
    );
    expect(calls).toHaveLength(0);
  });

  it("operatorIdentifier iso6523 value over 256 chars is rejected", async () => {
    const { tool, calls } = partiesTool();
    const r = await tool.handler({
      action: "set",
      args: {
        id: "pass-long",
        role: "manufacturer",
        legalName: "Acme",
        operatorIdentifier: { scheme: "iso6523", icd: "0199", value: "A".repeat(257) },
      },
    });
    expect(r.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("facilityIdentifier gln with empty string extension is rejected", async () => {
    const { tool, calls } = partiesTool();
    const r = await tool.handler({
      action: "set",
      args: {
        id: "pass-ext",
        role: "manufacturer",
        legalName: "Plant Corp",
        gln: "4012345678901",
        facilityIdentifier: { scheme: "gln", gln: "4012345678901", extension: "" },
      },
    });
    expect(r.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("operatorIdentifier doi accepts doi: and https://doi.org/ prefixes", async () => {
    const { tool, calls } = partiesTool();
    for (const doi of ["10.1234/x", "doi:10.1234/x", "https://doi.org/10.1234/x"]) {
      calls.length = 0;
      const r = await tool.handler({
        action: "set",
        args: {
          id: "pass11",
          role: "manufacturer",
          legalName: "DOI Corp",
          legacyOperatorId: "X",
          operatorIdentifier: { scheme: "doi", doi },
        },
      });
      expect(r.isError).toBeFalsy();
      expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({
        operatorIdentifier: { doi },
      });
    }
  });

  it("remove routes to the party delete endpoint", async () => {
    const { tool, calls } = partiesTool();
    await tool.handler({ action: "remove", args: { id: "pass12", role: "recycler" } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("DELETE");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/passports/pass12/parties/recycler",
    );
  });
});

describe("tracepass_templates — regulatory schema routing", () => {
  function templatesTool() {
    const stub = stubClient();
    const tool = named(buildTools(stub.client), "tracepass_templates");
    return { tool, calls: stub.calls };
  }

  it("list routes to GET /api/v1/templates", async () => {
    const { tool, calls } = templatesTool();
    await tool.handler({ action: "list", args: {} });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("GET");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe("/api/v1/templates");
  });

  it("get routes to GET /api/v1/templates/{category}", async () => {
    const { tool, calls } = templatesTool();
    await tool.handler({ action: "get", args: { category: "battery" } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/templates/battery",
    );
  });

  it("is marked read-only", () => {
    const { tool } = templatesTool();
    expect(tool.annotations.readOnlyHint).toBe(true);
  });
});

describe("tracepass_scope — scope-services actions", () => {
  function scopeTool() {
    const stub = stubClient();
    const tool = named(buildTools(stub.client), "tracepass_scope");
    return { tool, calls: stub.calls };
  }

  // ── annotations ──
  it("is marked NOT read-only (catalogue_run writes results)", () => {
    const { tool } = scopeTool();
    expect(tool.annotations.readOnlyHint).toBe(false);
  });

  it("is marked NOT destructive (no action overwrites or removes existing data)", () => {
    const { tool } = scopeTool();
    expect(tool.annotations.destructiveHint).toBe(false);
  });

  it("is marked NOT open-world (only accesses the TracePass account)", () => {
    const { tool } = scopeTool();
    expect(tool.annotations.openWorldHint).toBe(false);
  });

  // ── check ──
  it("check POSTs to /api/v1/scope/check", async () => {
    const { tool, calls } = scopeTool();
    await tool.handler({ action: "check", args: { category: "battery" } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("POST");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/scope/check",
    );
  });

  it("check sends all provided fields in the body", async () => {
    const { tool, calls } = scopeTool();
    await tool.handler({
      action: "check",
      args: {
        category: "battery",
        facts: { "battery.use": "ev" },
        role: "importer",
        locale: "de",
      },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({
      category: "battery",
      facts: { "battery.use": "ev" },
      role: "importer",
      locale: "de",
    });
  });

  it("check with contains array sends it in the body", async () => {
    const { tool, calls } = scopeTool();
    await tool.handler({
      action: "check",
      args: {
        category: "toys",
        contains: [{ label: "battery", facts: { "battery.weightKg": 0.4 } }],
      },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({
      category: "toys",
      contains: [{ label: "battery", facts: { "battery.weightKg": 0.4 } }],
    });
  });

  it("check with placedOnMarket sends it in the body", async () => {
    const { tool, calls } = scopeTool();
    await tool.handler({
      action: "check",
      args: { category: "battery", placedOnMarket: { date: "2027-03", precision: "month" } },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({
      placedOnMarket: { date: "2027-03", precision: "month" },
    });
  });

  it("check with vehicles category sends it (vehicles is scope-only, not a template category)", async () => {
    const { tool, calls } = scopeTool();
    await tool.handler({ action: "check", args: { category: "vehicles" } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({
      category: "vehicles",
    });
  });

  it("check with other category sends it", async () => {
    const { tool, calls } = scopeTool();
    await tool.handler({ action: "check", args: { category: "other" } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toMatchObject({
      category: "other",
    });
  });

  it("check with a role too long returns isError without calling the API", async () => {
    const { tool, calls } = scopeTool();
    const r = await tool.handler({ action: "check", args: { role: "x".repeat(121) } });
    expect(r.isError).toBe(true);
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(
      /Invalid args/,
    );
    expect(calls).toHaveLength(0);
  });

  it("check 429 scope_answer_cap is surfaced as a readable scope-specific message", async () => {
    // Override the stub to return a 429 scope_answer_cap
    const { client: stubbedClient } = stubClient({
      post: asyncStub(() => ({
        status: 429,
        ok: false,
        body: { error: "scope_answer_cap", limit: 100, resetAt: "2026-10-12T00:00:00.000Z" },
      })),
    });
    const tool = named(buildTools(stubbedClient), "tracepass_scope");
    const r = await tool.handler({ action: "check", args: { category: "battery" } });
    expect(r.isError).toBe(true);
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(
      /Scope check.*limit/i,
    );
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(/100/);
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(
      /2026-10-12/,
    );
  });

  it("check 403 returns a readable plan message via apiResult", async () => {
    const { client: stubbedClient } = stubClient({
      post: asyncStub(() => ({
        status: 403,
        ok: false,
        body: { error: "plan_upgrade_required", message: "This feature needs a higher plan." },
      })),
    });
    const tool = named(buildTools(stubbedClient), "tracepass_scope");
    const r = await tool.handler({ action: "check", args: { category: "battery" } });
    expect(r.isError).toBe(true);
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(/plan/i);
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(
      /do not retry/i,
    );
  });

  // ── catalogue_report ──
  it("catalogue_report GETs /api/v1/scope/catalogue", async () => {
    const { tool, calls } = scopeTool();
    await tool.handler({ action: "catalogue_report", args: {} });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("GET");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/scope/catalogue",
    );
  });

  it("catalogue_report sends classification, category and limit as query params", async () => {
    const { tool, calls } = scopeTool();
    await tool.handler({
      action: "catalogue_report",
      args: { classification: "missing", category: "battery", limit: 50 },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toContain(
      "classification=missing",
    );
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toContain(
      "category=battery",
    );
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toContain("limit=50");
  });

  it("catalogue_report sends changed=true as a query param", async () => {
    const { tool, calls } = scopeTool();
    await tool.handler({ action: "catalogue_report", args: { changed: true } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toContain("changed=true");
  });

  it("catalogue_report changed=false omits the param", async () => {
    const { tool, calls } = scopeTool();
    await tool.handler({ action: "catalogue_report", args: { changed: false } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).not.toContain("changed");
  });

  it("catalogue_report with an act (CELEX) filter sends it", async () => {
    const { tool, calls } = scopeTool();
    await tool.handler({ action: "catalogue_report", args: { act: "32023R1542" } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toContain(
      "act=32023R1542",
    );
  });

  it("catalogue_report 403 plan_upgrade_required is surfaced as a plan message", async () => {
    const { client: stubbedClient } = stubClient({
      get: asyncStub(() => ({
        status: 403,
        ok: false,
        body: {
          error: "plan_upgrade_required",
          feature: "scopeCatalogueEnabled",
          message: "The catalogue scope check is available from the Growth plan.",
        },
      })),
    });
    const tool = named(buildTools(stubbedClient), "tracepass_scope");
    const r = await tool.handler({ action: "catalogue_report", args: {} });
    expect(r.isError).toBe(true);
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(
      /plan_upgrade_required/,
    );
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(/Growth/);
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(
      /do not retry/i,
    );
  });

  it("catalogue_report limit over 500 returns isError without calling the API", async () => {
    const { tool, calls } = scopeTool();
    const r = await tool.handler({ action: "catalogue_report", args: { limit: 501 } });
    expect(r.isError).toBe(true);
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(
      /Invalid args/,
    );
    expect(calls).toHaveLength(0);
  });

  // ── catalogue_run ──
  it("catalogue_run POSTs to /api/v1/scope/catalogue/runs", async () => {
    const { tool, calls } = scopeTool();
    await tool.handler({ action: "catalogue_run", args: {} });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("POST");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/scope/catalogue/runs",
    );
  });

  it("catalogue_run with no args also works", async () => {
    const { tool, calls } = scopeTool();
    await tool.handler({ action: "catalogue_run" });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/scope/catalogue/runs",
    );
  });

  // ── catalogue_run_status ──
  it("catalogue_run_status GETs /api/v1/scope/catalogue/runs/{id}", async () => {
    const { tool, calls } = scopeTool();
    await tool.handler({
      action: "catalogue_run_status",
      args: { runId: "6650a1b2c3d4e5f6a7b8c9d0" },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("GET");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/scope/catalogue/runs/6650a1b2c3d4e5f6a7b8c9d0",
    );
  });

  it("catalogue_run_status URL-encodes the runId", async () => {
    const { tool, calls } = scopeTool();
    await tool.handler({ action: "catalogue_run_status", args: { runId: "abc/def" } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/scope/catalogue/runs/abc%2Fdef",
    );
  });

  it("catalogue_run_status missing runId returns isError without calling the API", async () => {
    const { tool, calls } = scopeTool();
    const r = await tool.handler({ action: "catalogue_run_status", args: {} });
    expect(r.isError).toBe(true);
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(
      /Invalid args/,
    );
    expect(calls).toHaveLength(0);
  });

  // ── unknown action ──
  it("an unknown action returns isError", async () => {
    const { tool } = scopeTool();
    const r = await tool.handler({ action: "frobnicate", args: {} });
    expect(r.isError).toBe(true);
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(
      /Unknown action/,
    );
  });
});

// ── SEC-08: path traversal guard ─────────────────────────────────────────────
describe("seg() — path-traversal guard", () => {
  /**
   * A tool handler calls seg() immediately before making the v1 API fetch.
   * Passing "." or ".." would normalise the URL to a different path
   * (e.g. /api/v1/passports/.. → /api/v1/), so seg() must reject them.
   *
   * Proven-red: with the original `const seg = (s) => encodeURIComponent(s)`
   * no error is thrown — the test's `rejects.toThrow()` assertion fails and
   * `calls` would have a hit (path traversal succeeded). After the fix the
   * assertion passes and `calls` remains empty.
   */

  it('tracepass_products get: id=".." throws SegError before any API call', async () => {
    const { client, calls } = stubClient();
    const tools = buildTools(client);
    const tool = named(tools, "tracepass_products");
    await expect(tool.handler({ action: "get", args: { id: ".." } })).rejects.toThrow(
      /Invalid path segment/,
    );
    expect(calls).toHaveLength(0);
  });

  it('tracepass_products get: id="." throws SegError before any API call', async () => {
    const { client, calls } = stubClient();
    const tools = buildTools(client);
    const tool = named(tools, "tracepass_products");
    await expect(tool.handler({ action: "get", args: { id: "." } })).rejects.toThrow(
      /Invalid path segment/,
    );
    expect(calls).toHaveLength(0);
  });

  it('tracepass_passports get: id=".." throws SegError before any API call', async () => {
    const { client, calls } = stubClient();
    const tools = buildTools(client);
    const tool = named(tools, "tracepass_passports");
    await expect(tool.handler({ action: "get", args: { id: ".." } })).rejects.toThrow(
      /Invalid path segment/,
    );
    expect(calls).toHaveLength(0);
  });

  it('tracepass_passport_fields update: fieldKey=".." throws SegError before any API call', async () => {
    const { client, calls } = stubClient();
    const tools = buildTools(client);
    const tool = named(tools, "tracepass_passport_fields");
    await expect(
      tool.handler({ action: "update", args: { id: "abc123", fieldKey: "..", value: "x" } }),
    ).rejects.toThrow(/Invalid path segment/);
    expect(calls).toHaveLength(0);
  });

  it('tracepass_templates get: category=".." throws SegError before any API call', async () => {
    const { client, calls } = stubClient();
    const tools = buildTools(client);
    const tool = named(tools, "tracepass_templates");
    await expect(tool.handler({ action: "get", args: { category: ".." } })).rejects.toThrow(
      /Invalid path segment/,
    );
    expect(calls).toHaveLength(0);
  });

  it("a normal id with special chars is still URL-encoded correctly", async () => {
    const { client, calls } = stubClient();
    const tools = buildTools(client);
    const tool = named(tools, "tracepass_products");
    // "abc/def" — the slash must be percent-encoded, not traversal
    await tool.handler({ action: "get", args: { id: "abc/def" } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/products/abc%2Fdef",
    );
  });
});

describe("EU DPP Registry (mode C) — prepare, record, undo", () => {
  const ID = "6650b2c3d4e5f6a7b8c9d0e1";
  function tools() {
    const stub = stubClient();
    const all = buildTools(stub.client);
    return {
      passports: named(all, "tracepass_passports"),
      lifecycle: named(all, "tracepass_passport_lifecycle"),
      calls: stub.calls,
    };
  }

  it("the preparation and acceptance actions are on tracepass_passports, not lifecycle", () => {
    const { passports, lifecycle } = tools();
    const p = actionsOf(passports);
    const l = actionsOf(lifecycle);
    for (const a of [
      "prepare_registry_upi",
      "prepare_registry_upload_file",
      "list_registry_submissions",
      "record_acceptance_test",
    ]) {
      expect(p, a).toContain(a);
      expect(l, a).not.toContain(a);
    }
    for (const a of ["record_registration", "undo_registration"]) {
      expect(l, a).toContain(a);
      expect(p, a).not.toContain(a);
    }
  });

  it("prepare_registry_upi POSTs to the registry-upi endpoint", async () => {
    const { passports, calls } = tools();
    const r = await passports.handler({ action: "prepare_registry_upi", args: { id: ID } });
    expect(r.isError).toBeFalsy();
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("POST");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      `/api/v1/passports/${ID}/registry-upi`,
    );
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toBeUndefined();
  });

  it("prepare_registry_upi without an id is refused with no HTTP call", async () => {
    const { passports, calls } = tools();
    const r = await passports.handler({ action: "prepare_registry_upi", args: {} });
    expect(r.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("prepare_registry_upload_file POSTs the passport ids", async () => {
    const { passports, calls } = tools();
    await passports.handler({
      action: "prepare_registry_upload_file",
      args: { passportIds: [ID, "6650b2c3d4e5f6a7b8c9d0e2"] },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("POST");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      "/api/v1/registry/upload-file",
    );
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toEqual({
      passportIds: [ID, "6650b2c3d4e5f6a7b8c9d0e2"],
    });
  });

  it("prepare_registry_upload_file refuses an empty list and more than 100 ids before calling the API", async () => {
    const { passports, calls } = tools();
    const empty = await passports.handler({
      action: "prepare_registry_upload_file",
      args: { passportIds: [] },
    });
    expect(empty.isError).toBe(true);
    const tooMany = await passports.handler({
      action: "prepare_registry_upload_file",
      args: { passportIds: Array.from({ length: 101 }, (_, i) => `id${String(i)}`) },
    });
    expect(tooMany.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("list_registry_submissions reads the open submissions of one environment", async () => {
    const { passports, calls } = tools();
    await passports.handler({
      action: "list_registry_submissions",
      args: { environment: "acceptance" },
    });
    expect(calls).toHaveLength(1);
    const call = calls[0] ?? expect.unreachable("calls[0] is missing");
    expect(call.method).toBe("GET");
    expect(call.path).toBe("/api/v1/registry/submissions?environment=acceptance");
    for (const args of [{}, { environment: "live" }]) {
      const bad = await passports.handler({ action: "list_registry_submissions", args });
      expect(bad.isError).toBe(true);
    }
    expect(calls).toHaveLength(1);
  });

  it("record_acceptance_test POSTs an acceptance record and nothing else", async () => {
    const { passports, calls } = tools();
    await passports.handler({
      action: "record_acceptance_test",
      args: { id: ID, result: "failed", errorCode: "E-42" },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("POST");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      `/api/v1/passports/${ID}/registration`,
    );
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toEqual({
      environment: "acceptance",
      result: "failed",
      errorCode: "E-42",
    });
  });

  it("record_acceptance_test without errorCode omits it, and refuses a result outside passed|failed", async () => {
    const { passports, calls } = tools();
    await passports.handler({
      action: "record_acceptance_test",
      args: { id: ID, result: "passed" },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toEqual({
      environment: "acceptance",
      result: "passed",
    });
    const bad = await passports.handler({
      action: "record_acceptance_test",
      args: { id: ID, result: "ok" },
    });
    expect(bad.isError).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it("record_registration POSTs a production record with the optional date and registration id", async () => {
    const { lifecycle, calls } = tools();
    await lifecycle.handler({
      action: "record_registration",
      args: { id: ID, placedOnMarketAt: "2027-03-01", registrationId: "REG-1" },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("POST");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      `/api/v1/passports/${ID}/registration`,
    );
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toEqual({
      environment: "production",
      placedOnMarketAt: "2027-03-01",
      registrationId: "REG-1",
    });
  });

  it("record_registration with only an id sends just the environment (the date defaults server-side)", async () => {
    const { lifecycle, calls } = tools();
    await lifecycle.handler({ action: "record_registration", args: { id: ID } });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).body).toEqual({
      environment: "production",
    });
  });

  it("record_registration refuses a malformed date and an over-long registration id before calling the API", async () => {
    const { lifecycle, calls } = tools();
    const date = await lifecycle.handler({
      action: "record_registration",
      args: { id: ID, placedOnMarketAt: "01/03/2027" },
    });
    expect(date.isError).toBe(true);
    const long = await lifecycle.handler({
      action: "record_registration",
      args: { id: ID, registrationId: "x".repeat(201) },
    });
    expect(long.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("undo_registration DELETEs with the environment as a query parameter", async () => {
    const { lifecycle, calls } = tools();
    await lifecycle.handler({
      action: "undo_registration",
      args: { id: ID, environment: "acceptance" },
    });
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).method).toBe("DELETE");
    expect((calls[0] ?? expect.unreachable("calls[0] is missing")).path).toBe(
      `/api/v1/passports/${ID}/registration?environment=acceptance`,
    );
  });

  it("undo_registration requires an environment", async () => {
    const { lifecycle, calls } = tools();
    const r = await lifecycle.handler({ action: "undo_registration", args: { id: ID } });
    expect(r.isError).toBe(true);
    expect((r.content[0] ?? expect.unreachable("r.content[0] is missing")).text).toMatch(
      /environment/,
    );
    expect(calls).toHaveLength(0);
  });

  it("an action called on the wrong tool names the right one", async () => {
    const { passports, lifecycle, calls } = tools();
    const a = await passports.handler({ action: "record_registration", args: { id: ID } });
    expect(a.isError).toBe(true);
    expect((a.content[0] ?? expect.unreachable("a.content[0] is missing")).text).toMatch(
      /tracepass_passport_lifecycle/,
    );
    const b = await lifecycle.handler({ action: "prepare_registry_upi", args: { id: ID } });
    expect(b.isError).toBe(true);
    expect((b.content[0] ?? expect.unreachable("b.content[0] is missing")).text).toMatch(
      /tracepass_passports/,
    );
    expect(calls).toHaveLength(0);
  });

  it("descriptions say the operator submits on the Registry website and TracePass never submits or verifies", () => {
    const { passports, lifecycle } = tools();
    for (const d of [passports.description, lifecycle.description]) {
      expect(d).toMatch(/Registry website/);
      expect(d).toMatch(/never submits to the Registry and never verifies/);
      expect(d).toMatch(/acceptance[^\n]*no legal effect/);
    }
  });

  it("record_registration is flagged for confirmation and says it locks the operator identifiers", () => {
    const { lifecycle } = tools();
    expect(lifecycle.description).toMatch(/record_registration[^\n]*Confirm with the user first/);
    expect(lifecycle.description).toMatch(/record_registration[^\n]*locked/);
  });

  it("place_on_market is not presented as the way into the EU DPP Registry", () => {
    const { lifecycle } = tools();
    const line =
      lifecycle.description.split("\n").find((l) => l.startsWith("- place_on_market")) ??
      expect.unreachable("the place_on_market line is missing");
    expect(line).toMatch(/NOT the way into the EU DPP Registry/);
    expect(line).not.toMatch(/registers it in the EU DPP registry/i);
  });
});

describe("tracepass_scope — platform error bodies are read by type", () => {
  const scope = (reply: StubReply) =>
    named(buildTools(stubClient({ post: () => Promise.resolve(reply) }).client), "tracepass_scope");

  it("check 429 scope_answer_cap names a numeric limit", async () => {
    const r = await scope({
      status: 429,
      ok: false,
      body: { error: "scope_answer_cap", limit: 100 },
    }).handler({ action: "check", args: { category: "battery" } });
    expect((r.content[0] ?? expect.unreachable("no content")).text).toContain(
      "(100 per day per account)",
    );
  });

  it("check 429 scope_answer_cap leaves out a limit that is not a number or text", async () => {
    const r = await scope({
      status: 429,
      ok: false,
      body: { error: "scope_answer_cap", limit: { value: 100 } },
    }).handler({ action: "check", args: { category: "battery" } });
    const text = (r.content[0] ?? expect.unreachable("no content")).text;
    expect(text).toMatch(/^Scope check limit reached\./);
    expect(text).not.toContain("object");
  });

  it("catalogue_run 409 relays the existing run id and status", async () => {
    const r = await scope({
      status: 409,
      ok: false,
      body: { error: "run_in_progress", run: { id: "run-7", status: "running" } },
    }).handler({ action: "catalogue_run", args: {} });
    expect((r.content[0] ?? expect.unreachable("no content")).text).toContain(
      "Existing run id: run-7 (status: running).",
    );
  });

  it("catalogue_run 409 does not print an existing run id that is not text", async () => {
    const r = await scope({
      status: 409,
      ok: false,
      body: { error: "run_in_progress", run: { id: { nested: true }, status: "running" } },
    }).handler({ action: "catalogue_run", args: {} });
    const text = (r.content[0] ?? expect.unreachable("no content")).text;
    expect(text).toContain("Catalogue run already in progress.");
    expect(text).not.toContain("Existing run id");
  });
});

describe("tracepass_access_grants — routing and the one-time token", () => {
  function grantsTool(overrides: Parameters<typeof stubClient>[0] = {}) {
    const stub = stubClient(overrides);
    return { tool: named(buildTools(stub.client), "tracepass_access_grants"), calls: stub.calls };
  }

  it("list, get, revoke and activity route to the access-grants endpoints", async () => {
    const { tool, calls } = grantsTool();
    await tool.handler({ action: "list", args: { status: "active", limit: 20, role: "recycler" } });
    await tool.handler({ action: "get", args: { id: "g1" } });
    await tool.handler({ action: "revoke", args: { id: "g1" } });
    await tool.handler({ action: "activity", args: { id: "g1", limit: 5, cursor: "c" } });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "GET /api/v1/access-grants?limit=20&role=recycler&status=active",
      "GET /api/v1/access-grants/g1",
      "DELETE /api/v1/access-grants/g1",
      "GET /api/v1/access-grants/g1/activity?limit=5&cursor=c",
    ]);
  });

  it("create posts the grant body and update patches without the id", async () => {
    const { tool, calls } = grantsTool();
    const body = {
      role: "recycler",
      label: "Acme Recycling",
      scope: { kind: "products", ids: ["a".repeat(24)] },
      evidence: { type: "contract", reference: "C-1" },
      expiresInDays: 365,
    };
    await tool.handler({ action: "create", args: body });
    await tool.handler({ action: "update", args: { id: "g1", purpose: "x" } });
    expect(calls[0]).toMatchObject({ method: "POST", path: "/api/v1/access-grants", body });
    expect(calls[1]).toMatchObject({
      method: "PATCH",
      path: "/api/v1/access-grants/g1",
      body: { purpose: "x" },
    });
  });

  it("a created grant's result tells the agent to hand the token over and not repeat it", async () => {
    const { tool } = grantsTool({
      post: () =>
        Promise.resolve({ status: 201, ok: true, body: { id: "g1", token: "pa_secret" } }),
    });
    const r = await tool.handler({ action: "create", args: { role: "recycler", label: "A" } });
    expect(r.isError).toBeUndefined();
    const notice = r.content[r.content.length - 1]?.text ?? "";
    expect(r.content.length).toBe(2);
    expect(notice).toMatch(/ONCE/);
    expect(notice).toMatch(/do not repeat/);
    expect(notice).not.toMatch(/pa_secret/);
  });

  it("an idempotent replay without a token gets no token notice", async () => {
    const { tool } = grantsTool({
      post: () =>
        Promise.resolve({ status: 201, ok: true, body: { id: "g1", tokenDelivered: true } }),
    });
    const r = await tool.handler({ action: "create", args: { role: "recycler", label: "A" } });
    expect(r.content).toHaveLength(1);
  });

  it("rejects an update with no id and a create with no label, with no HTTP call", async () => {
    const { tool, calls } = grantsTool();
    expect((await tool.handler({ action: "update", args: { label: "x" } })).isError).toBe(true);
    expect((await tool.handler({ action: "create", args: { role: "recycler" } })).isError).toBe(
      true,
    );
    expect(calls).toHaveLength(0);
  });

  it("scope: company takes no ids; products and passports need at least one", async () => {
    const { tool, calls } = grantsTool();
    const create = (scope: unknown) =>
      tool.handler({ action: "create", args: { role: "recycler", label: "A", scope } });
    expect((await create({ kind: "company", ids: ["a".repeat(24)] })).isError).toBe(true);
    expect((await create({ kind: "products" })).isError).toBe(true);
    expect((await create({ kind: "passports", ids: [] })).isError).toBe(true);
    expect(calls).toHaveLength(0);
    expect((await create({ kind: "company" })).isError).toBeUndefined();
    expect((await create({ kind: "products", ids: ["a".repeat(24)] })).isError).toBeUndefined();
  });

  it("expiresInDays takes 1 to 1825 or null, on create and update", async () => {
    const { tool, calls } = grantsTool();
    const create = (d: unknown) =>
      tool.handler({ action: "create", args: { role: "recycler", label: "A", expiresInDays: d } });
    expect((await create(1826)).isError).toBe(true);
    expect((await create(0)).isError).toBe(true);
    expect(calls).toHaveLength(0);
    expect((await create(1825)).isError).toBeUndefined();
    expect((await create(null)).isError).toBeUndefined();
    expect(
      (await tool.handler({ action: "update", args: { id: "g1", expiresInDays: 1826 } })).isError,
    ).toBe(true);
    await tool.handler({ action: "update", args: { id: "g1", expiresInDays: null } });
    expect(calls[calls.length - 1]).toMatchObject({ body: { expiresInDays: null } });
  });

  it("a 403 for a missing OAuth scope tells the user to reconnect with access_grants", async () => {
    const { tool } = grantsTool({
      get: () =>
        Promise.resolve({
          status: 403,
          ok: false,
          body: {
            error: "forbidden",
            message: "This access token is missing the required scope: access_grants:read",
          },
        }),
    });
    const r = await tool.handler({ action: "list" });
    expect(r.isError).toBe(true);
    expect(r.content[0]?.text).toMatch(/reconnect/);
    expect(r.content[0]?.text).toMatch(/access_grants/);
  });

  it("the description says authority grants are dashboard-only for update and revoke too", () => {
    const { tool } = grantsTool();
    expect(tool.description).toMatch(/dashboard-only end to end/);
    expect(tool.description).toMatch(/role_dashboard_only/);
  });

  it("the OAuth metadata of /mcp declares the access-grant scopes", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../src/http.ts", import.meta.url), "utf8");
    const block = /PROTECTED_RESOURCE_METADATA = \{[\s\S]*?scopes_supported: \[([^\]]*)\]/.exec(
      src,
    );
    expect(block?.[1]).toContain('"access_grants:read"');
    expect(block?.[1]).toContain('"access_grants:write"');
  });
});
