/**
 * HTTP-layer security regression tests.
 *
 * These tests start a real Node HTTP server on port 0 (random) and exercise
 * the request handler exported by src/http.ts. They lock in three of the
 * SEC-08 fixes so a regression re-opens a gap that fails here before it
 * ships:
 *
 *  1. GET and DELETE on MCP endpoints → 405 (stateless — no session to
 *     resume; without this check the SDK opens an infinite SSE stream and
 *     the old `await webRes.text()` call blocked forever, leaking ~180 KB
 *     per connection).
 *
 *  2. Request body > 1 MB → 413 (body cap prevents OOM on the server).
 *
 *  3. JSON-RPC batch > 10 messages → 400 batch_too_large (batch cap prevents
 *     event-loop exhaustion from parsing/validating huge batches).
 *
 * Proven-red protocol (owner rule): for each test, the fix was temporarily
 * reverted and the test was confirmed to FAIL before re-applying the fix.
 *
 * - GET → 405: with the `method !== "POST"` guard removed, the SDK returns
 *   200 SSE (with `Accept: text/event-stream`) — the assertion on 405 fails.
 * - Body cap → 413: with the BODY_LIMIT_BYTES guard removed from readBody,
 *   the server accepts the oversized body — the assertion on 413 fails.
 * - Batch cap → 400: with the batch-size guard removed, the 11-item batch
 *   reaches the SDK and returns 200 — the assertion on 400 fails.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { originHostRefusal, requestHandler } from "../src/http.js";

/**
 * Start the MCP request handler on a random port.
 * @returns the port it listens on and a function that closes it
 */
function startTestServer(): Promise<{ port: number; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = createServer(requestHandler);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        port,
        close: () =>
          new Promise<void>((r) => {
            server.close(() => {
              r();
            });
          }),
      });
    });
    server.once("error", reject);
  });
}

// ── SEC-08: GET / DELETE → 405 ────────────────────────────────────────────────
describe("SEC-08 — non-POST methods on MCP endpoints return 405", () => {
  let srv: { port: number; close: () => Promise<void> };

  beforeEach(async () => {
    srv = await startTestServer();
  });
  afterEach(async () => {
    await srv.close();
  });

  it("GET /mcp returns 405 with Allow: POST (not a hanging SSE stream)", async () => {
    const res = await fetch(`http://127.0.0.1:${String(srv.port)}/mcp`, {
      method: "GET",
      headers: { Accept: "text/event-stream" },
      signal: AbortSignal.timeout(2000), // must respond before the timeout
    });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("POST");
    await res.body?.cancel();
  });

  it("DELETE /mcp returns 405", async () => {
    const res = await fetch(`http://127.0.0.1:${String(srv.port)}/mcp`, {
      method: "DELETE",
      signal: AbortSignal.timeout(2000),
    });
    expect(res.status).toBe(405);
    await res.body?.cancel();
  });

  it("GET /compliance/mcp returns 405", async () => {
    const res = await fetch(`http://127.0.0.1:${String(srv.port)}/compliance/mcp`, {
      method: "GET",
      headers: { Accept: "text/event-stream" },
      signal: AbortSignal.timeout(2000),
    });
    expect(res.status).toBe(405);
    await res.body?.cancel();
  });

  it("GET /supplier/mcp returns 405 (path without token)", async () => {
    // /supplier/mcp (no token in path) also matches the supplier handler
    const res = await fetch(`http://127.0.0.1:${String(srv.port)}/supplier/mcp`, {
      method: "GET",
      headers: { Accept: "text/event-stream" },
      signal: AbortSignal.timeout(2000),
    });
    expect(res.status).toBe(405);
    await res.body?.cancel();
  });
});

// ── SEC-08: body size cap → 413 ───────────────────────────────────────────────
describe("SEC-08 — oversized request body returns 413", () => {
  let srv: { port: number; close: () => Promise<void> };

  beforeEach(async () => {
    srv = await startTestServer();
  });
  afterEach(async () => {
    await srv.close();
  });

  it("POST /mcp body > 1 MB returns 413 request_too_large", async () => {
    // Default limit is 1 048 576 bytes; send 1 byte over.
    const oversizedBody = "x".repeat(1_048_577);
    const res = await fetch(`http://127.0.0.1:${String(srv.port)}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: oversizedBody,
      signal: AbortSignal.timeout(10_000),
    });
    expect(res.status).toBe(413);
    const json = (await res.json()) as Record<string, string>;
    expect(json.error).toBe("request_too_large");
  });
});

// ── SEC-08: JSON-RPC batch cap → 400 ─────────────────────────────────────────
describe("SEC-08 — oversized JSON-RPC batch returns 400", () => {
  let srv: { port: number; close: () => Promise<void> };

  beforeEach(async () => {
    srv = await startTestServer();
  });
  afterEach(async () => {
    await srv.close();
  });

  it("batch of 11 tools/list messages returns 400 batch_too_large", async () => {
    const batch = Array.from({ length: 11 }, (_, i) => ({
      jsonrpc: "2.0",
      id: i + 1,
      method: "tools/list",
      params: {},
    }));
    const res = await fetch(`http://127.0.0.1:${String(srv.port)}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(batch),
      signal: AbortSignal.timeout(5000),
    });
    expect(res.status).toBe(400);
    const json = (await res.json()) as Record<string, string>;
    expect(json.error).toBe("batch_too_large");
  });

  it("batch of exactly 10 messages is NOT rejected with batch_too_large", async () => {
    const batch = Array.from({ length: 10 }, (_, i) => ({
      jsonrpc: "2.0",
      id: i + 1,
      method: "tools/list",
      params: {},
    }));
    const res = await fetch(`http://127.0.0.1:${String(srv.port)}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(batch),
      signal: AbortSignal.timeout(5000),
    });
    // The batch passes the cap check — whatever the SDK returns, it is not 400.
    expect(res.status).not.toBe(400);
  });
});

describe("the /mcp 401 challenge asks for the default scopes only", () => {
  it("names scope without the access-grant scopes, while the metadata still advertises them", async () => {
    const srv = await startTestServer();
    try {
      const res = await fetch(`http://127.0.0.1:${String(srv.port)}/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "tracepass_products", arguments: { action: "list" } },
        }),
      });
      expect(res.status).toBe(401);
      const challenge = res.headers.get("www-authenticate") ?? "";
      expect(challenge).toContain(
        'scope="passports:read passports:write regulatory:read offline_access"',
      );
      expect(challenge).not.toContain("access_grants");
      await res.body?.cancel();
      const meta = await fetch(
        `http://127.0.0.1:${String(srv.port)}/.well-known/oauth-protected-resource`,
      );
      const scopes = ((await meta.json()) as { scopes_supported: string[] }).scopes_supported;
      expect(scopes).toEqual(expect.arrayContaining(["access_grants:read", "access_grants:write"]));
    } finally {
      await srv.close();
    }
  });
});

describe("OAuth challenge and metadata agree (RFC 6750, RFC 9728)", () => {
  /**
   * POST a tools/call with no credential and read the 401 challenge.
   * @param port the test server's port
   * @param path the endpoint path
   * @returns the WWW-Authenticate header
   */
  async function challengeOf(port: number, path: string): Promise<string> {
    const res = await fetch(`http://127.0.0.1:${String(port)}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "tracepass_templates", arguments: { action: "list" } },
      }),
    });
    expect(res.status).toBe(401);
    await res.body?.cancel();
    return res.headers.get("www-authenticate") ?? "";
  }

  it("every scope the /mcp challenge asks for is declared in its protected-resource metadata", async () => {
    const srv = await startTestServer();
    try {
      const challenge = await challengeOf(srv.port, "/mcp");
      const asked = (/scope="([^"]*)"/.exec(challenge)?.[1] ?? "").split(" ").filter(Boolean);
      expect(asked.length).toBeGreaterThan(0);
      const meta = (await (
        await fetch(`http://127.0.0.1:${String(srv.port)}/.well-known/oauth-protected-resource`)
      ).json()) as { scopes_supported: string[] };
      expect(asked.filter((s) => !meta.scopes_supported.includes(s))).toEqual([]);
    } finally {
      await srv.close();
    }
  });

  it.each(["/mcp", "/compliance/mcp"])(
    "%s: a request with no credential gets no error code (RFC 6750 §3.1)",
    async (path) => {
      const srv = await startTestServer();
      try {
        const challenge = await challengeOf(srv.port, path);
        expect(challenge).toMatch(/^Bearer /);
        expect(challenge).toContain("resource_metadata=");
        expect(challenge).not.toMatch(/\berror="/);
      } finally {
        await srv.close();
      }
    },
  );
});

// ── DNS-rebinding guard: Origin and Host on the MCP endpoints ───────────────────
describe("Origin / Host guard on the MCP endpoints", () => {
  let srv: { port: number; close: () => Promise<void> };

  beforeEach(async () => {
    srv = await startTestServer();
  });
  afterEach(async () => {
    await srv.close();
  });

  const listBody = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });

  /**
   * POST a tools/list to a path, with an optional Origin header.
   * @param path the endpoint path
   * @param origin the Origin header, if any
   * @returns the response
   */
  function post(path: string, origin?: string): Promise<Response> {
    return fetch(`http://127.0.0.1:${String(srv.port)}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(origin ? { Origin: origin } : {}),
      },
      body: listBody,
      signal: AbortSignal.timeout(3000),
    });
  }

  it.each(["/mcp", "/compliance/mcp", "/supplier/mcp", "/supplier/mcp/abcdefghijklmnop1234"])(
    "%s refuses a foreign Origin with 403 before anything else runs",
    async (path) => {
      const res = await post(path, "https://evil.example");
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: string }).error).toBe("forbidden_origin");
    },
  );

  it("/mcp serves a request with no Origin (server-side clients) and one from an own origin", async () => {
    expect((await post("/mcp")).status).toBe(200);
    expect((await post("/mcp", "https://ai.tracepass.eu")).status).toBe(200);
  });

  it("the discovery documents stay readable from a foreign Origin", async () => {
    const res = await fetch(
      `http://127.0.0.1:${String(srv.port)}/.well-known/mcp/server-card.json`,
      { headers: { Origin: "https://evil.example" } },
    );
    expect(res.status).toBe(200);
  });
});

describe("originHostRefusal", () => {
  const origins = new Set(["https://ai.tracepass.eu"]);

  it("checks the host only when hosts are configured", () => {
    expect(originHostRefusal({ host: "anything:8080" }, origins, new Set())).toBeUndefined();
    const hosts = new Set(["ai.tracepass.eu"]);
    expect(originHostRefusal({ host: "ai.tracepass.eu" }, origins, hosts)).toBeUndefined();
    expect(originHostRefusal({ host: "rebound.example" }, origins, hosts)).toMatch(
      /rebound\.example/,
    );
    expect(originHostRefusal({}, origins, hosts)).toMatch(/\(none\)/);
    // Case-insensitive, and the scheme's default port is the same host.
    expect(originHostRefusal({ host: "AI.TracePass.eu:443" }, origins, hosts)).toBeUndefined();
    expect(originHostRefusal({ host: "ai.tracepass.eu:8443" }, origins, hosts)).toMatch(/8443/);
  });

  it("refuses an Origin only when one is sent and not allowed", () => {
    expect(originHostRefusal({}, origins, new Set())).toBeUndefined();
    expect(
      originHostRefusal({ origin: "https://ai.tracepass.eu" }, origins, new Set()),
    ).toBeUndefined();
    expect(originHostRefusal({ origin: "null" }, origins, new Set())).toMatch(/null/);
  });
});
