# TracePass MCP Server

[![Listed on Glama](https://glama.ai/mcp/servers/malinoto/tracepass-mcp-server/badges/score.svg)](https://glama.ai/mcp/servers/malinoto/tracepass-mcp-server)
[![smithery badge](https://smithery.ai/badge/malinoto/tracepass-mcp-server)](https://smithery.ai/servers/malinoto/tracepass-mcp-server)

A [Model Context Protocol](https://modelcontextprotocol.io) server for
**[TracePass](https://www.tracepass.eu)** — the EU Digital Product
Passport platform. It lets AI assistants (Claude, Cursor, IDE agents)
manage products, Digital Product Passports, economic-operator parties,
and GS1 EPCIS 2.0 supply-chain events.

It speaks the full MCP protocol — **tools**, **resources**, **resource
templates**, and **prompts**.

## Two ways to use it

The same server core ships two ways:

1. **Hosted** — point your MCP client at `https://ai.tracepass.eu/mcp`.
   Nothing to install; always current.
2. **Local (npm)** — run `tracepass-mcp-server` via `npx`. The MCP
   client launches it as a subprocess and speaks MCP over stdio.

## Authentication

The server accepts **either** of TracePass's two v1 auth methods on the
same `Authorization: Bearer …` header — it forwards whatever you send to
the API, which decides. Pick the one that fits how you're connecting:

|               | **API key**                              | **OAuth 2.0**                                       |
| ------------- | ---------------------------------------- | --------------------------------------------------- |
| Best for      | A single user, scripts, server-to-server | AI assistants / apps acting **on a user's behalf**  |
| What you send | A static `tp_…` key as a Bearer token    | A scoped access token obtained via the OAuth flow   |
| Setup         | Mint at **Developer → API Keys**         | The user clicks **Connect** and approves scopes     |
| Scope         | All-or-nothing (the whole workspace)     | Exactly the scopes the user granted; revocable      |
| Works with    | Hosted **and** local (npx)               | Hosted endpoint only (needs a browser consent step) |

**Which should an AI assistant use?** If your MCP client supports OAuth
(Claude.ai, ChatGPT, and others), prefer **OAuth** — the user authorizes
the connection once on a TracePass consent screen, you never handle a
secret, and access is least-privilege and revocable. If your client only
takes a header/token, use an **API key**.

### OAuth 2.0 (recommended for hosted clients)

No config beyond pointing your client at the hosted endpoint — discovery
is automatic. On the first unauthenticated request the server returns a
`401` whose `WWW-Authenticate` header carries a `resource_metadata` URL
(RFC 9728) pointing at `/.well-known/oauth-protected-resource`, which
names the TracePass authorization server. The client runs the standard
**authorization-code flow with PKCE** (`/api/oauth/authorize` →
`/api/oauth/token`), the user approves scopes, and the client stores +
refreshes the token. If you distribute your own client, register an app
under **Developer → OAuth Apps** to get a `client_id`; many hosted
clients self-register via Dynamic Client Registration automatically.

Request only the scopes you need, e.g. `passports:read passports:write
offline_access`; managing access grants needs `access_grants:read` / `access_grants:write`. Users manage connected apps (and revoke) under
**Developer → OAuth Apps → Connected Apps**.

### API key

Mint a `tp_…` key under **Developer → API Keys** and send it as a Bearer
token.

**Hosted:**

```json
{
  "mcpServers": {
    "tracepass": {
      "url": "https://ai.tracepass.eu/mcp",
      "headers": { "Authorization": "Bearer tp_YOUR_KEY" }
    }
  }
}
```

**Local (npx / stdio)** — the local subprocess can't do an interactive
OAuth consent step, so it's API-key only, via the `TRACEPASS_API_KEY` env:

```json
{
  "mcpServers": {
    "tracepass": {
      "command": "npx",
      "args": ["-y", "tracepass-mcp-server"],
      "env": {
        "TRACEPASS_API_KEY": "tp_YOUR_KEY"
      }
    }
  }
}
```

Optional env vars:

| Var                         | Default                    | Purpose                                                                                                                               |
| --------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `TRACEPASS_BASE_URL`        | `https://app.tracepass.eu` | Override the TracePass API base URL (e.g. point at a local stack).                                                                    |
| `TRACEPASS_AUTH_SERVER_URL` | `https://app.tracepass.eu` | Public OAuth authorization-server origin advertised in discovery metadata. Set this when `TRACEPASS_BASE_URL` is an internal address. |
| `MCP_BODY_LIMIT_BYTES`      | `1048576` (1 MB)           | Maximum request body size. Requests over the limit are rejected with 413 before reaching the SDK.                                     |
| `MCP_BATCH_LIMIT`           | `10`                       | Maximum JSON-RPC messages in a single batch request. Oversized batches are rejected with 400 `batch_too_large`.                       |
| `PORT`                      | `8080`                     | Listen port for the hosted HTTP service.                                                                                              |

The hosted endpoint accepts **POST only** on `/mcp`, `/compliance/mcp`, and the supplier paths. GET and DELETE are rejected with 405 to prevent the SDK's stateless transport from opening an unbounded SSE stream.

## Tools

The TracePass v1 API operations are grouped into **9 tools**.
Each takes an action enum plus action-specific arguments. The tools are:

- `tracepass_products` - manage the product catalogue (list, get, create, create_batch, update products; get_links lists every published passport link of a product plus its model page, get_model_qr renders the model page QR).
- `tracepass_passports` - manage Digital Product Passports (list, get, compliance check, registry-readiness check, prepare an EU DPP Registry registration, record an acceptance test, get/set condition flags, create, get QR, list snapshots, get snapshot), by id or by serial. Passports are identified via GS1 or four additional EN 18219 schemes (iso15459, iec61406, did, doi); battery passports accept only gs1 and iso15459 (Art. 77(3)). **Condition flags** are approved yes/no facts (e.g. battery: `hasBMS`, `rechargeable`, `externalStorageOnly`, `isStationaryBess`) that gate conditional legal duties — setting an approved flag may make additional fields required and block publishing if those fields are empty.
- `tracepass_passport_fields` - update a passport's category-specific data fields, by id or by serial.
- `tracepass_passport_parties` - set or remove a passport's economic-operator parties (manufacturer, importer, etc.).
- `tracepass_epcis` - export, capture, and query a passport's GS1 EPCIS 2.0 supply-chain events.
- `tracepass_templates` - list and get the DPP category field schemas, each field traced to the EU instrument that mandates it.
- `tracepass_access_grants` - share restricted passport data with a partner through an access grant, and list, change, revoke or audit the grants issued. The token is returned once on create; authority-role grants are dashboard-only.
- `tracepass_scope` - check whether a product type needs a Digital Product Passport (check), read the company's catalogue-wide scope report (catalogue_report), and trigger or poll a catalogue refresh run (catalogue_run, catalogue_run_status).
- `tracepass_passport_lifecycle` - irreversible and public-facing passport and product lifecycle actions (record_registration, undo_registration, place_on_market, suspend, archive, archive_product); the assistant must confirm with the user before each call.

Each tool's full action set:

| Tool                           | Actions                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tracepass_products`           | `list`, `get`, `create`, `create_batch`, `update`, `get_links`, `get_model_qr`                                                                                                                                                                                                                                                           |
| `tracepass_passports`          | `list`, `get`, `compliance`, `registry_readiness`, `prepare_registry_upi`, `prepare_registry_upload_file`, `list_registry_submissions`, `record_acceptance_test`, `get_condition_flags`, `set_condition_flags`, `capture_measurements`, `list_measurements`, `latest_measurements`, `create`, `get_qr`, `list_snapshots`, `get_snapshot` |
| `tracepass_passport_fields`    | `update`                                                                                                                                                                                                                                                                                                                                 |
| `tracepass_passport_parties`   | `set`, `remove`                                                                                                                                                                                                                                                                                                                          |
| `tracepass_epcis`              | `export`, `capture`, `capture_job`, `query`                                                                                                                                                                                                                                                                                              |
| `tracepass_templates`          | `list`, `get`                                                                                                                                                                                                                                                                                                                            |
| `tracepass_scope`              | `check`, `catalogue_report`, `catalogue_run`, `catalogue_run_status`                                                                                                                                                                                                                                                                     |
| `tracepass_passport_lifecycle` | `record_registration`, `undo_registration`, `place_on_market`, `suspend`, `archive`, `archive_product`                                                                                                                                                                                                                                   |
| `tracepass_access_grants`      | `list`, `get`, `create`, `update`, `revoke`, `activity`                                                                                                                                                                                                                                                                                  |

Restricted and authority passport data is read through access grants the owner issues in the TracePass dashboard (role, scope, purpose, expiry); `tracepass_access_grants` lists, creates, changes and revokes them for the non-authority roles (authority grants are dashboard-only). It needs an OAuth connection approved for the `access_grants:read` / `access_grants:write` scopes, or an API key with "May manage access grants" switched on in the dashboard. A GTIN-only address (no serial) answers a public model page of the product, not a unit's passport.

**Changed in 1.24.0:** `archive`, `archive_by_serial`, `suspend`, `suspend_by_serial`, and `place_on_market` moved from `tracepass_passports` to `tracepass_passport_lifecycle`; `archive` on products moved there as `archive_product`. This separates irreversible and public-facing actions so a client's "always allow" on the read-only passport tool no longer also allows them. Calls to the old names on the old tools return an error naming the new tool.

The actions that read or change one passport by serial (`get`, `get_qr`, the
condition-flag and measurement actions, fields `update`, EPCIS `export`, lifecycle
`suspend` and `archive`) take its TracePass `id` **or** the customer's own
`serial` (not both). A serial is unique only _within a GTIN_, so if the same
serial exists under two GTINs in your account a serial-only call returns
**409 `ambiguous_serial`** — pass the optional `gtin` arg to pick one.

**Changed in 1.30.0:** the `*_by_serial` actions (`get_by_serial`,
`get_qr_by_serial`, `update_by_serial`, `export_by_serial`, `suspend_by_serial`,
`archive_by_serial`, …) are folded into their base action, which now takes
`serial` as well as `id`. The old names are no longer listed but still work.
Input schemas are now strict: a call with an unknown key fails instead of having
the key ignored, and a call that sends both `id` and `serial` fails instead of
using `id`.

**Changed in 1.32.0:** the same strictness now covers objects nested in `args` (a
measurement, a `lineage` predecessor, an access grant's `scope` and `evidence`, the
scope check's `placedOnMarket` and `contains`) and every tool of the DPP Assistant
and supplier servers. An unknown key is an error that names it. Maps whose keys you
choose, such as `facts` and `fieldValues`, stay open here.

The **`tracepass_passports` `compliance`** action returns a three-tier
compliance verdict (`compliant` / `compliant_with_warnings` /
`incomplete`) with regulation-cited findings — missing required fields,
missing economic-operator parties, format issues, and per-category
conditional rules. Read-only; use it to gap-check a passport, fix the
cited gaps, then re-check.

A **`compliant` verdict means this passport satisfies the rules encoded here**,
not _this product may be placed on the market_. The field specifications are
hand-authored from the regulations, not an official EU artefact, and delegated
acts are still landing. It is not legal advice.

### Second-life batteries

A repurposed, remanufactured or reused battery needs a **new** passport
linked to the original one(s) (Battery Regulation Art. 77(7)). Pass a
`lineage` block to `tracepass_passports` `create`:

```json
{
  "predecessors": [
    { "internalPassportId": "<your original passport id>", "trigger": "repurposing" }
  ]
}
```

A predecessor is named by `internalPassportId` (one of your own passports)
or by its resolvable `identifier`. `trigger` is one of
`preparation_for_reuse`, `preparation_for_repurposing`, `repurposing` or
`remanufacturing`. The platform derives `batteryStatus` from the
triggers, stores the block immutably, and links your own originals back
to the new passport (`successors`). A battery placed on the market before
18 Feb 2027 has no original passport: send an empty list with
`noPredecessorReason`. Rule violations return 422 with the rule code.

### Battery measurements (living record)

`capture_measurements` pushes over-life data from your own equipment into a
published battery passport: state of health, fades, cycle counts, dynamic
values, state of charge, negative events, temperature history (Battery
Regulation Annex XIII point 4). Every measurement is kept; the newest per
field becomes the passport's current value and sets `dynamicDataAsOf`.
`list_measurements` and `latest_measurements` read them back.

They are metered against the plan's monthly measurement allowance, not the
daily write budget. Paid plans keep counting past the allowance at no
charge; the Free plan stops at its allowance. Reading a passport is never
metered.

### Registering a battery passport in the EU DPP Registry

The economic operator registers a battery passport itself: on the EU DPP
Registry website under its own EU Login, with its own registration tool
(below), or with TracePass as its registration software (its own key and a
signed agreement; set up in the dashboard, not here). TracePass prepares
what the operator submits and records what the operator reports; these
tools never submit to the Registry and never verify the outcome.

1. `tracepass_passports` `registry_readiness` — would the Registry's
   formal checks pass?
2. `tracepass_passports` `prepare_registry_upi` returns the exact address
   (`upi`) to paste into the Registry's online form. For several passports,
   `prepare_registry_upload_file` (`{ passportIds }`, up to 100) returns
   `xml` to upload unchanged under `filename`; passports that would fail are
   left out and listed in `excluded` with a reason, because the Registry
   fails a whole file on one bad entry.
3. The Registry's **acceptance** environment is for testing and has no legal
   effect: `tracepass_passports` `record_acceptance_test` records its result
   and changes nothing else.
4. After registering in **production**, `tracepass_passport_lifecycle`
   `record_registration` records it (`placedOnMarketAt` defaults to today):
   the passport is marked placed on the market and its operator and facility
   identifiers lock. `undo_registration` removes a mistaken record.

To register without the website, the operator runs the open-source
[registration tool](https://github.com/malinoto/tracepass-dpp-registry-tool)
with its own Registry key, which TracePass never sees. A person approves the
passports in the TracePass dashboard, the tool submits them and reports the
answer. `tracepass_passports` `list_registry_submissions` (`{ environment }`)
shows what has no result yet; running the tool again finishes it.

These actions need a paid plan; a connected app (OAuth) must act for an
admin or owner. `place_on_market` submits to an EN 18222 registry API and is
not a way into the EU DPP Registry, which does not accept it.

### A note on writes

Some actions **cost money or are irreversible** — the server's tool
descriptions tell the model so:

- **`tracepass_passports` `create`** makes a draft passport. A draft
  takes no plan DPP slot and is not billed; the slot, and any overage
  past the plan cap, is taken when the passport is published in the
  TracePass dashboard. Each create counts against the daily write budget.
- **`tracepass_passport_lifecycle` `archive`** is irreversible — it takes the
  passport off public view (its URL shows an archive notice, machine formats
  answer 404, and only an authority access grant still reads it). Use
  `suspend` (reversible) when a change might be undone. `record_registration` records the operator's registration in
  the production EU DPP Registry and locks the passport's operator
  identifiers. `place_on_market` is a legal act (a registration through an
  EN 18222 registry API).
  These actions live on a separate tool so an "always allow" on reading
  does not also allow them.
- **`tracepass_epcis`** — `export`, `capture` and `query` are on every plan,
  Free included; captured events count against the plan's event allowance,
  and `capture` over it returns an overage or hard-block message.
  `capture` takes `errorBehaviour`, sent as the `GS1-Capture-Error-Behaviour` header:
  `rollback` (the default) stores none of the document's events when one is invalid
  (the job is `failed`); `proceed` stores the valid events and reports each invalid
  one in the job's errors. An event whose `eventID` is already stored is
  not stored again and is listed in `skippedDuplicates`. `query` accepts
  `EQ_eventID` among its parameters; event ids TracePass issues are `urn:uuid:`.

## Resources

Read-only entity data you can attach as conversation context:

- `tracepass://products` — the product catalogue
- `tracepass://product/{id}` — one product
- `tracepass://passport/{id}` — one passport, full field detail
- `tracepass://passport/{id}/epcis` — a passport's EPCIS 2.0 events
- `tracepass://passport/{id}/compliance` — a passport's compliance verdict
- `tracepass://passport/{id}/registry-readiness` — a mechanical pre-submission check modelled on the EU DPP Registry's formal gate: mandatory-field presence, formatting, a resolvable public link, item-level granularity, and a well-formed commodity code only where the category carries one (none for batteries: a battery passport's registration identifier is not entered in the customs declaration), and, for EV, LMT and industrial (over 2 kWh) batteries, conformance to the Commission's published battery data model that the Registry validates against. Not the substantive compliance verdict, and not a guarantee of the real registry's response: the Registry does not yet run its battery semantic validation. Battery only.
- `tracepass://passport/{id}/snapshots` — the snapshot history of a passport (newest first): a snapshot on publish and after every change to a non-draft passport; each entry carries version, reason (e.g. published, field_edit, status_change, baseline), actor, snapshotAt, contentHash, hashMethod (`jcs-sha256` for new snapshots, `sorted-json-sha256` for older ones), previousHash (hash chain), hashValid (re-verified on read), chainLink, and a list-level chain verdict, restorable flag, and field count.
- `tracepass://templates` — all 13 DPP category field schemas
- `tracepass://template/{category}` — one category's full field schema
- `tracepass://reference/{passports|lifecycle|scope|parties|templates}` — long-form reference the tool descriptions point at (identifier scheme shapes, refusal codes, EU DPP Registry action detail, scope argument values). Kept out of the tool descriptions so `tools/list` stays small; read on demand

## Prompts

Reusable DPP workflows the client surfaces as slash-commands:

- `audit_passport` — review a passport for completeness and
  compliance readiness
- `onboard_product` — create a product and its first passport
- `explain_dpp_requirements` — explain what a category's compliant DPP
  must contain, and the regulation behind each field
- `compliance_gap_check` — produce a prioritised, regulation-cited list
  of what's blocking a passport's compliant publication
- `register_battery_passport` — walk the operator through registering a
  published battery passport in the EU DPP Registry: readiness, the address
  or upload file to submit on the Registry website, then recording the result
- `review_epcis_events` — summarise a passport's supply-chain trail

## For suppliers: answering a data request

A second, separate endpoint serves **suppliers** who receive a TracePass data
request. It is not part of the tools above. The request email carries a
personal address:

```
https://ai.tracepass.eu/supplier/mcp/<token>
```

Add it to an AI assistant as a custom connector. For clients that can set
headers, `https://ai.tracepass.eu/supplier/mcp` with
`Authorization: Bearer <token>` works too. The token authorises that one
request only; there is no account and no OAuth. The assistant can then:

| Tool                 | What it does                                                                                                                                                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_request`        | Start here: who is asking, for which product, and every field asked for, each with its meaning, unit, format and legal source; plus answers already sent and the review outcome                                           |
| `validate_answers`   | A dry run: what would be stored, which keys were not requested, and what does not fit. Writes nothing                                                                                                                     |
| `get_upload_command` | The best way to attach a datasheet or certificate when the assistant can run shell commands: returns a `curl` command that uploads the file from disk and prints a `documentId` to cite (PDF, Office, CSV, PNG/JPEG/WebP) |
| `upload_evidence`    | Attach a very small file (a few kilobytes) inline as base64; prefer `get_upload_command`, or cite a URL or note                                                                                                           |
| `submit_answers`     | Send answers with evidence per value to the requester's human review; can be repeated (answers merge) until reviewed                                                                                                      |
| `get_review_status`  | Whether the requester has reviewed them, the outcome, accepted fields, and when the link expires                                                                                                                          |

Answers go to the requester's human review; they never publish anything on
their own.

## DPP Assistant: EU passport questions

A third endpoint answers **questions about EU Digital Product Passport law**
for anyone with a free TracePass account:

```
https://ai.tracepass.eu/compliance/mcp
```

Add it to an AI assistant as a custom connector (in Claude: Customize →
Connectors → "+ Add" → "Add custom connector"), then sign in with a TracePass
account when asked. It uses OAuth; no API key is needed. Answers cite their
source, and each company gets about 100 answers a day. Full guide:
[tracepass.eu/docs/dpp-assistant](https://www.tracepass.eu/docs/dpp-assistant).

| Tool                                              | What it does                                                                                                       |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `scope_check`                                     | Whether EU law requires a passport for a type of product, from when, and what it requires of each role             |
| `required_fields`                                 | The data a passport must contain for a category, with the article requiring each field and who may see it          |
| `what_changed`                                    | Changes in EU passport law and standards for your categories since a date; planned items are marked as not yet law |
| `registry_guidance`                               | The EU DPP Registry and the technical side: registration, identifiers, data carriers, formats and standards        |
| `create_draft_passport`                           | Creates a **draft** passport in your own account; publishing stays with you in TracePass                           |
| `report_answer`                                   | Reports an answer you think is wrong or unclear, for review                                                        |
| `get_profile`, `update_profile`, `delete_profile` | The company facts the assistant remembers between questions, so you do not repeat them                             |

## Development

```bash
npm install
npm run build        # tsc -> dist/
npm run typecheck
npm test             # vitest
npm run lint
npm start            # run the hosted HTTP service locally (:8080)
npm run start:stdio  # run the stdio server locally
```

The hosted service is a plain Node HTTP server (`dist/http.js`),
stateless — each request carries its own API key and builds a fresh
MCP session. It is containerised via the `Dockerfile`; the hosted endpoint
runs in the EU.

## Listed on Glama

This server is published in the [official MCP Registry](https://registry.modelcontextprotocol.io)
as `eu.tracepass/tracepass` and listed on [Glama](https://glama.ai/mcp/servers/malinoto/tracepass-mcp-server):

[![TracePass MCP server](https://glama.ai/mcp/servers/malinoto/tracepass-mcp-server/badges/card.svg)](https://glama.ai/mcp/servers/malinoto/tracepass-mcp-server)

## License

MIT
