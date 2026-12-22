# tracepass-mcp-server

MCP server for TracePass — lets AI assistants manage products, Digital Product
Passports, economic-operator parties, and GS1 EPCIS 2.0 events over the TracePass
v1 REST API. Speaks the full MCP protocol: tools, resources, resource templates,
prompts. Read `README.md` for usage; this file is the agent guardrail layer.

> **This is a PUBLIC npm package** (`tracepass-mcp-server`, integrators `npx` it).
> Nothing internal — no prod paths, SSH aliases, secrets, hosting details, or
> operational fingerprint — belongs in this repo. Deploy/ops artefacts and
> release keys live in private repos kept outside this one. Keep it that way when
> editing this file.

## Architecture (the one rule everything serves)

**One server core, every transport — the tool surface must never drift between
the hosted endpoint and the local package.**

- `src/server.ts` — `createMcpServer(config)`: builds the `McpServer` with all
  tools/resources/prompts. **Transport-agnostic** — knows nothing about stdio vs HTTP.
- `src/http.ts` — hosted entrypoint (the Node service behind `https://ai.tracepass.eu/mcp`).
  Stateless: fresh server+transport per request, credential from `Authorization: Bearer …`.
- `src/stdio.ts` — local/`npx` entrypoint. Client launches it as a subprocess; key
  from `TRACEPASS_API_KEY` env.
- Both call the **same** `createMcpServer`. Only the transport + key source differ.
  Any change to the tool surface must go through the core so both forms stay identical.
- `src/usage-log.ts` — one `mcp_usage` JSON line per hosted request on stdout:
  JSON-RPC method, tool + action, credential KIND (none / api_key / oauth /
  supplier_token), status, user-agent. Never the IP, the token or tool arguments.
  It is how real `tools/call` use is told apart from catalog and liveness probes.
- `src/supplier-server.ts` — a **second, separate server** for suppliers answering
  one data request, served only by `http.ts` at `/supplier/mcp/<token>` (token in
  the path, for URL-only connectors) and `/supplier/mcp` (Bearer header). Its
  credential is the request token, not an account: **no auth gate and no
  `WWW-Authenticate` challenge on that path**, because an OAuth prompt is a dead
  end for someone with no TracePass account. A bad or missing token becomes a
  readable tool error (`supplierResult`). Its tools (the array returned in
  `src/supplier-server.ts`; the README's "For suppliers" table lists them — keep
  the two in lockstep) sit over the platform's `/api/supplier/v1/*`, which owns
  every rule (requested keys only, merge until
  review, rate limit). It is not in the `eu.tracepass/tracepass` listing, the
  server card or the main tool list, and its README table deliberately avoids
  the `` `name` — description `` pattern so mcppedia does not count its tools as
  the main server's.
- `src/compliance-server.ts` — a **third server**, the DPP Assistant, served by
  `http.ts` at `/compliance/mcp`. It answers what EU DPP law asks of a company
  (scope, required fields, what changed, registry guidance, the saved compliance
  profile) and can start a draft passport; the tool array is
  `buildComplianceTools()`. Unlike the supplier path it authenticates like the main
  endpoint (`tp_` key or OAuth, with its own `WWW-Authenticate` challenge and
  per-path RFC 9728 metadata at
  `/.well-known/oauth-protected-resource/compliance/mcp`, whose `resource` is exactly
  `https://ai.tracepass.eu/compliance/mcp`), and it has its own card at
  `/.well-known/mcp/compliance-server-card.json`, not mirrored on www. Every platform
  call carries `X-Source: assistant`, so answers are logged and capped on that
  channel. The platform owns every answer; the server adds three things only:
  - **the source rule** (`SOURCE_RULE`) in every answer and the server instructions
    (`COMPLIANCE_INSTRUCTIONS`): answer from a tool result, never from memory, never
    rank vendors. **A tool description says only what the tool does**: no instruction
    to the model, no other tool's name. Directories refuse descriptions that instruct
    the model (Anthropic's submission asks the submitter to confirm it), so routing and
    wording rules go in the instructions or the answer.
    `tests/compliance-descriptions.test.ts` reads `tools/list` and fails on either;
  - **the answer rules next to the data**: `withClosingDisclaimer` adds
    `ANSWER_WORDING_RULE` (a duty's holder is the subject, never "you must") to every
    answer, and `NEEDS_INPUT_RULE` (settle what the user's own message already says,
    call again, ask only the rest) to a `needs_input` one. A rule only in the
    descriptions was dropped in the runner's accuracy benchmark;
  - **the closing disclaimer**: `withClosingDisclaimer` repeats the envelope's
    `disclaimer` as a separate final text block ("End your answer with this line,
    word for word"), always last. Left only inside the JSON, models drop it from most
    answers.
    **A tool argument must exist in the v1 request.** `/api/v1/scope/check` is strict
    (an undeclared field or fact is 400 `invalid_input`), so an argument the tool
    advertises but the API lacks fails on every call that uses it. The model then
    retries without it, so nothing looks broken. A test checks `scope_check`'s posted
    body against the published OpenAPI schema.
    Its registry entry is `server.compliance.json` (`eu.tracepass/compliance`), a
    separate listing from `server.json`. Its behaviour is measured by an eval set in
    the private runner repo; a tool-description change can move the scores, so re-run
    it after one.

**Auth: the hosted server supports BOTH a `tp_` API key AND OAuth 2.0 — and it's
a pass-through, not a branch.** `src/http.ts` forwards the client's
`Authorization: Bearer <token>` to the v1 API unchanged; the **platform's unified
auth gate** decides whether it's a `tp_…` service-account key or an OAuth access
token. The MCP server never inspects the token type. OAuth-capable clients
(Claude.ai etc.) discover the authorization server via the RFC 9728
`/.well-known/oauth-protected-resource` challenge; the local `stdio` form is
API-key-only (`TRACEPASS_API_KEY`) because a subprocess has no browser for the
OAuth consent step. **Consequence:** `401` responses from the hosted endpoint are
_normal_ — they're the RFC 9728 start-auth signal an OAuth client gets before it
has a token, plus token-expiry retries. A 401 here is not a fault; the path
works with both `api_key` and `oauth` (both show 200s in `apiRequestLog`). Don't "fix" the 401s by removing the challenge.

**Auth is METHOD-AWARE, not blanket.** The MCP handshake +
discovery — `initialize`, `tools/list`, `prompts/list`, `resources/list`,
`ping`, etc. (`PUBLIC_METHODS` in `src/http.ts`) — are served WITHOUT a
credential; only methods whose handlers hit the v1 API (`tools/call`,
`resources/read`, `prompts/get`) require a Bearer token. **Why:** MCP catalogs

- scanners (Glama and some others) probe unauthenticated — when `tools/list` was
  gated behind auth, they got 401 and listed the server as **"0 tools"** although the
  tools existed. Discovery must precede auth. The gate is fail-closed (unparseable
  / unknown / batched-mixed body → require auth), and `tools/call` still returns a
  real 401 + `WWW-Authenticate`. Don't re-gate `tools/list`/`initialize` — you'll
  re-break catalog discovery. Expected live behaviour: anon `tools/list` → the full
  tool list, `tools/call` → 401.

**Origin / Host guard (DNS rebinding) on the three MCP endpoints** (`/mcp`,
`/compliance/mcp`, `/supplier/mcp…`), in `originHostRefusal()`: a request whose `Origin`
is not a TracePass origin (or in `MCP_ALLOWED_ORIGINS`) gets 403 `forbidden_origin`; a
request with no `Origin`, which is every server-side MCP client, passes. The `Host` is
checked only when `MCP_ALLOWED_HOSTS` is set, so a local stack reached by a container
name keeps working; production lists the public host and the container names an
internal caller uses. The SDK's own `enableDnsRebindingProtection` options are
deprecated in favour of middleware, so they are not used. The discovery documents
(`/.well-known/...`) are not guarded.

**mcppedia is a SEPARATE case — it does NOT introspect the live server; it parses
the GitHub README.** Its `bots/extract-schemas.ts` feeds the README to Claude
Haiku (regex fallback if that fails) and writes the result to a `servers.tools` DB
column; the daily score bot reads that column, never the endpoint. So making
`tools/list` public did nothing for mcppedia's "0 tools" Grade-F — the lever is
the **README**. Every tool must appear as parseable ``\`tool_name\` — description``
lines (Haiku's format and the regex fallback) **within the first 8000 chars** of
`README.md` — the extractor only reads `readme.slice(0, 8000)`. Keep that block
early and don't let README growth push it past 8000 bytes. mcppedia re-extracts
rows whose `tools` column is `[]` daily, so a parseable README self-heals the
score on the next run; no maintainer action needed. `tests/registry-files.test.ts`
fails when a main tool's line is not inside the window. (Their `refresh-score`
endpoint is maintainer-gated AND only recomputes from the stored column — it
won't re-extract, so it can't fix this either.)

**Tools call the v1 API over HTTP, not `lib/` in-process** (`src/api-client.ts`).
Deliberate: the v1 route handlers already own API-key auth, idempotency, the 402
overage flow, plan-gating, and rate-limit counters — re-implementing that in the
tools would drift. One bug surface, not two. The loopback hop when hosted is
negligible. Don't "optimize" this into direct lib calls.

## Tool/result conventions to preserve

- **Resource tools, not ~23 flat ones** (`src/tools.ts`: `tracepass_products`,
  `tracepass_passports`, `tracepass_passport_fields`, `tracepass_passport_parties`,
  `tracepass_epcis`, `tracepass_templates`, `tracepass_scope`,
  `tracepass_passport_lifecycle`, `tracepass_access_grants`; `SERVER_CARD` in `src/http.ts`
  must list the same set, which `tests/tools.test.ts` enforces; the action count grows, so count it from `buildTools()` rather than quoting one). Each takes `action`
  (enum) + `args` (shape depends on `action`). MCP `inputSchema` can't branch on
  `action`, so `args` is declared permissively and each handler validates against
  the specific per-action Zod schema (`ACTION_SCHEMAS`). When adding an endpoint,
  add an action to the right resource tool — don't add a new flat tool unless it's
  genuinely a new resource.
- **One action per operation, addressed by `id` or `serial`.** An action on one passport
  takes `id` or `serial` (+ `gtin` on 409 ambiguous_serial) through `byRef()` /
  `passportPath()`; don't add a `*_by_serial` twin. The retired `*_by_serial` names live
  in the per-tool `*_ALIASES` tables: `actionEnum()` maps them before the SDK validates
  (so they stay out of the published enum) and the handler maps them again through
  `canonicalAction()` (for a direct caller). `tests/published-schema.test.ts` proves both.
- **The published input schema is built by `publishedInputSchema()`**, not passed raw:
  strict at the top level and in `args` (`additionalProperties: false`; an unknown key
  is refused, not dropped), with `action` and `args` described. Catalogues count only
  those two top-level parameters when they score parameter descriptions. Each tool's
  `example` is the schema's JSON Schema `examples` (catalogues detect examples by that
  keyword, not by an "Example:" line in the description, so the description does not
  repeat it). Zod drops an object's `examples` from the input JSON Schema when any
  property, at any depth, is a transform, so nothing in a published schema may be one:
  an `action` that accepts retired aliases maps them with `overwrite()` (a check), never
  `z.preprocess`, and the `byRef()` preprocess stays in the per-action schemas the handler
  checks. `tests/published-schema.test.ts` fails if a tool's examples go missing.
- **Every input object is strict on all three servers, nested ones included**
  (`z.strictObject`): a misnamed key must be an error, never dropped, or a tool answers
  without a fact the caller gave. Only maps (`z.record`: `facts`, `fieldValues`) are
  open. `tests/strict-inputs.test.ts` walks every published schema.
- **`tools/list` is read into the model's context every conversation: keep it small.**
  `npm run measure:tools` prints bytes per tool (`-- --check` fails over budget);
  `tests/tools-list-size.test.ts` holds a size budget and a description-free contract
  (`tests/fixtures/tools-contract.json`: names, annotations, schemas). A tool description
  carries what picks the action and keeps the caller safe (args, required fields,
  confirmations, irreversible effects, plan gates); per-scheme shapes, refusal-code lists
  and response fields go in `src/reference.ts`, served as `tracepass://reference/<slug>`
  resources and pointed at from the description. Describe a parameter once, in the tool
  description or the property, not both.
- **402 / 403 / 429 are meaningful results, not exceptions** (`src/result.ts`).
  402 payment required (past-due subscription, or a metered write over the plan's
  allowance) → tell the user, don't retry: no tool accepts an overage charge;
  403 plan-gate → tell the user, don't retry; 429 → daily budget spent, retry tomorrow. Surface these as
  readable `isError: true` text so the model can explain them. Don't let them throw.
- **Billable / irreversible actions are spelled out in the tool description** so
  the model warns the user first. Keep that discipline when adding actions —
  especially anything that publishes or bills. Creating a passport makes an
  unbilled draft; plan slots and overage are taken at publish, in the dashboard.
- Resources = read-only context (`tracepass://…` URIs) — they DO I/O (GET-only
  fetches against the v1 API via the shared client) but never mutate; keep them
  side-effect-free (no writes, no billable calls). Prompts = workflow seeds that
  encode TracePass's intended approach (review before publish, no bulk
  creation without consent) and are genuinely pure (static `GetPromptResult` text,
  no I/O at registration or get). Keep prompts pure and resources read-only. The prose in the prompts and the server instructions names tools and actions;
  `tests/prompts-drift.test.ts` fails when one of those names is not published (a new
  value or code word that is not a tool or action goes in its `NOT_A_NAME` list).

## Releasing (THREE independent channels)

A release ships over **three separate channels off the same `src/`** — doing one
does NOT do the others, and **publishing to npm does NOT update the hosted
endpoint**:

1. **npm** — `v*.*.*` git tag push → `.github/workflows/publish.yml` (OIDC), never
   laptop `npm publish`. **Bump with `npm version patch|minor|major`, never by hand.**
   The `version` lifecycle script (`scripts/sync-version.mjs`) writes the new version
   into `server.json` (both spots: top-level `version` + `packages[0].version`), the top-level `version` of
   `server.compliance.json` and `MCP_SERVER_INFO` in `src/server.ts`, and stages them into the same release
   commit. When the marketing repo is a sibling checkout it also regenerates the www
   server-card mirror; commit that one there. `tests/version-lockstep.test.ts` still
   fails if any copy drifts. Keep `"mcpName": "eu.tracepass/tracepass"`.
2. **MCP Registry** (`eu.tracepass/tracepass`) — separate `mcp-publisher` step,
   DNS-namespace auth.
3. **Hosted endpoint** (`ai.tracepass.eu/mcp`) — a separate redeploy of this source.

The exact release/deploy procedure (auth, keys, deploy mechanics) is internal —
it is **not** documented in this public repo. Run the `publish-npm-package` skill,
which holds the full steps.

## Before changing anything

- `npm run check` green (lint, Prettier check, typecheck, tests). `tsconfig.json` covers src and
  tests with `noEmit`; `tsconfig.build.json` is the build (`npm run build`, the Dockerfile).
- The ESLint rules and the TypeScript base settings come from the
  `@tracepass/code-standard` package (`eslint.config.mjs`, `tsconfig.json` `extends`).
  Add rules or stricter settings on top; never switch one of its rules off.
- The v1 API contract is owned by `tracepass-platform` — if a tool needs a field
  the API doesn't return, the change starts there, not here.
- Listed on Glama + Smithery (`glama.json`, `smithery-config-schema.json`); keep
  those in sync if tool/config surface changes.

---

_The v1 API contract is owned by the TracePass platform; release procedures and
cross-repo conventions live in the private workspace tooling, not in this public
repo._
