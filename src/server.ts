/**
 * The TracePass MCP server factory.
 *
 * `createMcpServer(config)` builds an `McpServer` with every
 * TracePass tool registered, bound to an API client. It is
 * TRANSPORT-AGNOSTIC — it knows nothing about stdio vs HTTP. The
 * caller connects it to a transport:
 *   - the hosted `/mcp` route → WebStandardStreamableHTTPServerTransport
 *   - the standalone npm package → StdioServerTransport
 *
 * One factory, every transport — so the tool surface can never
 * drift between the hosted endpoint and the local package.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { TracePassClient } from "./api-client.js";
import { buildTools, publishedInputSchema, SegError } from "./tools.js";
import { registerResources } from "./resources.js";
import { registerPrompts } from "./prompts.js";
import { errorResult } from "./result.js";

/**
 * Server identity reported to MCP clients.
 *
 *  THIS IS THE ONLY PLACE THE VERSION IS WRITTEN. `http.ts` reads it for both
 *  the server card and the initialize response — do not re-type the literal
 *  there. Keep it in step with `package.json` + `server.json` on a release;
 *  a stale value here makes a correct deploy look like a failed one, because
 *  the endpoint keeps reporting the old version while serving the new code.
 */
export const MCP_SERVER_INFO = {
  name: "tracepass",
  version: "1.33.3",
} as const;

/** What the main server needs to reach the v1 API on behalf of one caller. */
export interface CreateMcpServerConfig {
  /**
   * Base URL of the TracePass app — e.g. "https://app.tracepass.eu".
   *  The hosted route passes its own origin; the npm package passes
   *  the public URL (or a customer override).
   */
  baseUrl: string;
  /** The caller's tp_ API key — every v1 call is made as this key. */
  apiKey: string;
  /** The end user's IP, forwarded to the platform (hosted only). */
  forwardedFor?: string;
}

/**
 * Build a fully-wired TracePass `McpServer`. The caller is
 * responsible for connecting it to a transport via `.connect()`.
 * @param config base URL, credential and optional forwarded address for the v1 calls
 * @returns the configured server, not yet connected to a transport
 */
export function createMcpServer(config: CreateMcpServerConfig): McpServer {
  const server = new McpServer(MCP_SERVER_INFO, {
    instructions:
      "Tools for the TracePass Digital Product Passport platform. " +
      "Answer a question about what EU law requires (whether a product " +
      "type needs a passport, from when, under which act, or what a " +
      "passport must contain) by calling tracepass_scope (action: check) " +
      "or tracepass_templates (action: get) and citing the article they " +
      "return, even when no passport or product is named; never answer it " +
      "from memory. " +
      "Reads are free. Creating a passport makes an unbilled draft: a " +
      "plan slot, and any overage past the cap, is taken only when it " +
      "is published in TracePass. Writes count against the daily API " +
      "budget, so never create passports in bulk without the user's " +
      "explicit consent. " +
      "Irreversible actions (archive, suspend, record_registration, " +
      "place_on_market) are in tracepass_passport_lifecycle — always confirm " +
      "with the user before calling them; prefer suspend when a change might " +
      "need undoing, except that a passport placed on the market cannot be " +
      "suspended (it must stay public). " +
      "EU DPP Registry: the economic operator registers a battery passport " +
      "itself, on the Registry website or with its own registration tool " +
      "(which reports its own results). TracePass prepares what it submits " +
      "(tracepass_passports prepare_registry_upi / prepare_registry_upload_file) " +
      "and records what it reports (record_registration for production; " +
      "record_acceptance_test for the acceptance environment, which has no " +
      "legal effect). These tools never submit to the Registry and never " +
      "verify the outcome. " +
      "Restricted and authority passport data is read through access grants " +
      "the owner issues; tracepass_access_grants manages them (authority roles " +
      "are dashboard-only). A GTIN-only address (no serial) answers a public model page of " +
      "the product, not a unit's passport.",
  });

  const client = new TracePassClient({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    forwardedFor: config.forwardedFor,
  });

  for (const tool of buildTools(client)) {
    // The SDK passes validated args (typed from the Zod shape) as the
    // first param + a RequestHandlerExtra second param we don't use.
    // A handler that throws would surface as an opaque protocol
    // error, so we catch and convert to a readable isError result.
    // The result is cast to the SDK's CallToolResult — our ToolResult
    // is a structurally-compatible subset (text content only).
    const cb = async (args: Record<string, unknown>) => {
      try {
        return await tool.handler(args);
      } catch (err) {
        // SegError has a safe, user-facing message (path-segment rejection) —
        // surface it directly so the caller knows which argument to fix.
        if (err instanceof SegError) {
          return errorResult(err.message);
        }
        // All other errors may contain internal details (paths, URLs, stack
        // traces). Log them server-side with a random ref id and return only
        // the generic message to the caller.
        const eid = Math.random().toString(36).slice(2, 10);
        process.stderr.write(
          `[tool:${tool.name}:${eid}] ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
        );
        return errorResult(`Tool "${tool.name}" failed unexpectedly (ref: ${eid}).`);
      }
    };
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: publishedInputSchema(tool.inputSchema, tool.example),
        outputSchema: tool.outputSchema,
        // The Claude directory reads the listing name from annotations.title, not the
        // top-level title, so it carries the same text in both places.
        annotations: { ...tool.annotations, title: tool.title },
      },
      cb,
    );
  }

  // Resources (entity data the user attaches as context) + prompts
  // (reusable DPP workflows the client surfaces as slash-commands).
  // `ping` and capability negotiation are handled by the SDK itself
  // once a transport is connected — no wiring needed.
  registerResources(server, client);
  registerPrompts(server);

  return server;
}
