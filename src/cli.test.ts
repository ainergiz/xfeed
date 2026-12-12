import { expect, it } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

async function runOffline(args: string[]) {
  const home = await mkdtemp(join(tmpdir(), "xfeed-cli-"));
  const config = join(home, ".config", "xfeed", "config.json");
  const fixture = JSON.stringify({
    authToken: "not-a-token",
    ct0: "test-only",
  });
  const preload = join(home, "offline.js");
  try {
    await mkdir(join(home, ".config", "xfeed"), { recursive: true });
    await writeFile(config, fixture);
    await writeFile(
      preload,
      `
      Object.defineProperty(process.stdin, "isTTY", { value: true });
      globalThis.fetch = async (url, options) => {
        const headers = new Headers(options?.headers);
        if (options.credentials === "omit" && !headers.has("cookie") && !headers.has("authorization")) {
          console.log("public", url);
          return new Response("", {status: 503});
        }
        console.log("session request");
        throw new Error("The operation timed out.");
      };
    `
    );
    const result = Bun.spawnSync({
      cmd: [
        process.execPath,
        "--preload",
        preload,
        join(import.meta.dir, "index.tsx"),
        ...args,
      ],
      env: { HOME: home, TERM_PROGRAM: "Rex", NODE_ENV: "test" },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      timeout: 5000,
    });
    expect(await readFile(config, "utf8")).toBe(fixture);
    expect(result.exitCode).toBe(1);
    return result.stdout.toString() + result.stderr.toString();
  } finally {
    await rm(home, { force: true, recursive: true });
  }
}

it("keeps saved settings when an interactive session check times out", async () => {
  const output = await runOffline([]);
  expect(output).toContain("Network error");
  expect(output).not.toContain("re-authenticate");
});

it("skips session checks and resets when previewing a public post", async () => {
  const output = await runOffline([
    "--preview",
    "https://twitter.com/webb/status/555?ref=share",
    "--reset-auth",
  ]);
  expect(output).toContain("public https://x.com/webb/status/555");
  expect(output).toContain("HTTP 503");
  expect(output).not.toContain("session request");
});

it("explains a missing preview URL without exposing a stack trace", async () => {
  const output = await runOffline(["--preview"]);
  expect(output).toContain("--preview <url>");
  expect(output).not.toContain("node_modules");
  expect(output).not.toContain("session request");
});
