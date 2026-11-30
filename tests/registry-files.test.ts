import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The MCP Registry refuses a server description longer than 100 characters
 * (422 at publish time), and nothing else checks it: `npm version` and the npm
 * publish both succeed, so the limit only shows once the release is half shipped.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const REGISTRY_FILES = ["server.json", "server.compliance.json"];

describe("registry files", () => {
  for (const file of REGISTRY_FILES) {
    it(`${file} has a description the registry accepts (at most 100 characters)`, () => {
      const { description } = JSON.parse(readFileSync(join(root, file), "utf8")) as {
        description?: unknown;
      };
      expect(typeof description).toBe("string");
      const text = typeof description === "string" ? description : "";
      expect(text.length).toBeGreaterThan(0);
      expect(text.length).toBeLessThanOrEqual(100);
    });
  }
});

/**
 * Scanners that read the npm package rather than the repository (Canopii) score a
 * security policy only when the tarball carries one, so the package ships it.
 */
describe("npm package contents", () => {
  it("ships SECURITY.md next to README and LICENSE", () => {
    const out = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
      cwd: root,
      encoding: "utf8",
    });
    // npm 11 answers an array of packs; npm 12 an object keyed by package name.
    // npm 10 runs `prepare` despite --ignore-scripts and its output precedes the JSON.
    const parsed = JSON.parse(out.slice(Math.max(0, out.search(/^[[{]/m)))) as unknown;
    const packs = (Array.isArray(parsed) ? parsed : Object.values(parsed as object)) as {
      files?: { path: string }[];
    }[];
    const paths = (packs[0]?.files ?? []).map((f) => f.path);
    expect(paths).toEqual(expect.arrayContaining(["SECURITY.md", "README.md", "LICENSE"]));
  });
});

/**
 * mcppedia does not call the server: it extracts the tool list from the first
 * 8,000 characters of the README, as `` `name` - description `` lines, and scores
 * from that. A tool whose line starts past the window, or is cut by it, is missing
 * from the listing.
 */
describe("README tool list for README-parsing directories", () => {
  it("names every main tool as a `name` - description line within the first 8000 characters", async () => {
    const { buildTools } = await import("../src/tools.js");
    const { TracePassClient } = await import("../src/api-client.js");
    const window = readFileSync(join(root, "README.md"), "utf8").slice(0, 8000);
    const tools = buildTools(
      new TracePassClient({ baseUrl: "https://example.invalid", apiKey: "tp_x" }),
    );
    for (const t of tools) {
      expect(window, t.name).toMatch(new RegExp(`\`${t.name}\` - [^\\n]+\\n`));
    }
  });
});
