import { expect } from "vitest";

/**
 * Pick the item with a given name out of a list, failing the test when it is absent.
 * @param items the list to search, each entry carrying a `name`
 * @param name the name to look for
 * @returns the matching entry
 */
export function named<T extends { name: string }>(items: readonly T[], name: string): T {
  return items.find((item) => item.name === name) ?? expect.unreachable(`${name} was not found`);
}

/**
 * Make a synchronous stub look like the asynchronous client method it replaces, so a
 * test double can answer with a plain value instead of an `async` function with no `await`.
 * @param fn the synchronous stub
 * @returns a function with the same parameters that resolves to the stub's result
 */
export function asyncStub<A extends unknown[], R>(
  fn: (...args: A) => R,
): (...args: A) => Promise<R> {
  return (...args) => Promise.resolve(fn(...args));
}

/**
 * The actions a tool publishes in its `action` enum. The enum sits behind the
 * alias mapping (a preprocess pipe) on tools that accept retired action names,
 * so it is read from the pipe's output schema there.
 * @param tool the tool definition
 * @param tool.inputSchema the tool's input shape
 * @returns the published action names
 */
export function actionsOf(tool: { inputSchema: Record<string, unknown> }): string[] {
  // The published enum: an action schema that also accepts retired aliases carries
  // the published set as its `enum` meta.
  const schema = tool.inputSchema.action as
    | { options?: string[]; meta?: () => { enum?: string[] } | undefined }
    | undefined;
  return schema?.meta?.()?.enum ?? schema?.options ?? expect.unreachable("no action enum");
}
