import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { SourceError } from "./clients.ts";
import { refreshSlot } from "./live.ts";
import { SNAPSHOT_URI, type LiveSnapshot } from "./snapshot.ts";
import { taskRows } from "./google.ts";
import { trackedThreadState } from "./slack.ts";

const filePath = (name: string) =>
  fileURLToPath(new URL(name, import.meta.url));

for (const mode of ["mcp", "api"]) {
  test(`live snapshot aggregates ${mode} responses over Goose's stdio resource`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "goose-live-test-"));
    const config = join(directory, "config.json");
    await writeFile(
      config,
      JSON.stringify({
        timeZone: "UTC",
        google: {
          mode,
          tokenEnv: "FIXTURE_GOOGLE",
        },
        linear: { tokenEnv: "FIXTURE_LINEAR" },
        github: {
          mode,
          tokenEnv: "FIXTURE_GITHUB",
          login: "octocat",
        },
        slackPersonal: {
          mode,
          tokenEnv: "FIXTURE_PERSONAL",
          workspaceId: "TPERSONAL",
          workspaceUrl: "https://personal.slack.com",
          channelId: "CPERSONAL",
        },
        slackWork: {
          mode,
          tokenEnv: "FIXTURE_WORK",
          workspaceId: "TWORK",
          workspaceUrl: "https://work.slack.com",
          userId: "UWORK",
          trackedThreads: [
            { channelId: "CCOMMON", timestamp: "1786889000.000001" },
          ],
        },
      }),
    );
    const client = new Client({ name: "live-fixture", version: "1" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [
        "--import",
        filePath("upstream-fixture.ts"),
        filePath("server.ts"),
        "--config",
        config,
      ],
      env: {
        FIXTURE_GOOGLE: "fixture-google",
        FIXTURE_LINEAR: "fixture-linear",
        FIXTURE_GITHUB: "fixture-github",
        FIXTURE_PERSONAL: "fixture-personal",
        FIXTURE_WORK: "fixture-work",
      },
    });
    try {
      await client.connect(transport);
      assert.equal(client.getServerCapabilities()?.tools, undefined);
      const content = (await client.readResource({ uri: SNAPSHOT_URI }))
        .contents[0];
      assert.ok("text" in content);
      assert.doesNotMatch(
        content.text,
        /fixture-(google|linear|github|personal|work)/,
      );
      const snapshot: LiveSnapshot = JSON.parse(content.text);
      assert.equal(snapshot.mode, "live");
      assert.deepEqual(
        Object.fromEntries(
          snapshot.sections.map(({ id, rows }) => [id, rows[0]?.title]),
        ),
        {
          calendar: "Team sync",
          overdue: "Overdue task",
          upcoming: "Upcoming task",
          linear: "Linear mention",
          reviews: "Newer request",
          personal: "Personal message",
          mentions: "Dashboard mention",
          threads: "Unread tracked reply",
        },
      );
      assert.ok(snapshot.sections.every((section) => section.updatedAt));
      const html = (await client.readResource({ uri: "ui://dashboard/main" }))
        .contents[0];
      assert.ok("text" in html);
      assert.match(html.text, /Live dashboard/);
      assert.doesNotMatch(html.text, /Demo · mock data/);
    } finally {
      await client.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
}

test("a rate-limited section keeps its last successful result and obeys Retry-After", async () => {
  let calls = 0;
  const slot = {
    sections: [
      {
        id: "source",
        title: "Source",
        rows: [{ title: "Saved", detail: "" }],
        updatedAt: "2026-01-01",
        notice: "",
      },
    ],
    nextRead: 0,
    async read() {
      calls++;
      throw new SourceError("rate-limit", 120_000);
    },
  };
  await refreshSlot(slot);
  await refreshSlot(slot);
  assert.equal(calls, 1);
  assert.equal(slot.sections[0].rows[0].title, "Saved");
  assert.match(slot.sections[0].notice, /Stale.*rate limit/);
  assert.ok(slot.nextRead > Date.now() + 100_000);
});

test("task buckets use local dates and deadlines and tracked threads respect read state", () => {
  const data = taskRows(
    [
      {
        title: "Due today",
        deadlineDate: "2026-01-01",
        scheduledDate: "2025-12-30",
      },
      { title: "Late", due: "2025-12-31T00:00:00Z" },
      { title: "Done", completed: true, deadlineDate: "2025-12-25" },
    ],
    "America/Los_Angeles",
    7,
    new Date("2026-01-02T01:00:00Z"),
  );
  assert.deepEqual(
    data.upcoming.map((task) => task.title),
    ["Due today"],
  );
  assert.deepEqual(
    data.overdue.map((task) => task.title),
    ["Late"],
  );
  const root = { ts: "1.000001", last_read: "2.000001" };
  const reply = { ts: "3.000001", user: "UOTHER" };
  assert.deepEqual(trackedThreadState([root, reply], "UME"), {
    confirmed: true,
    message: reply,
  });
  assert.deepEqual(
    trackedThreadState([{ ...root, last_read: reply.ts }, reply], "UME"),
    { confirmed: true },
  );
  assert.equal(
    trackedThreadState([{ ts: root.ts }, reply], "UME")?.confirmed,
    false,
  );
});

test(
  "OAuth CLI rejects a mismatched state and saves a token after a valid PKCE callback",
  { timeout: 15_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "goose-oauth-test-"));
    const config = join(directory, "config.json");
    await writeFile(
      config,
      JSON.stringify({ google: { clientId: "fixture-id" } }),
    );
    const child = spawn(
      process.execPath,
      [
        "--import",
        filePath("upstream-fixture.ts"),
        filePath("sign-in.ts"),
        "google",
        "--config",
        config,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    const exit = once(child, "exit");
    try {
      let output = "";
      let url: URL | undefined;
      for await (const chunk of child.stdout) {
        output += chunk;
        const href = output.match(/https:\/\/accounts\.google\.com\S+/)?.[0];
        if (!href) continue;
        url = new URL(href);
        assert.equal(url.searchParams.get("code_challenge_method"), "S256");
        assert.equal(url.searchParams.get("access_type"), "offline");
        const callback = new URL(url.searchParams.get("redirect_uri")!);
        callback.searchParams.set("state", "incorrect");
        callback.searchParams.set("code", "fixture-code");
        assert.equal((await fetch(callback)).status, 400);
        callback.searchParams.set("state", url.searchParams.get("state")!);
        assert.equal((await fetch(callback)).status, 200);
        break;
      }
      assert.ok(url);
      assert.equal((await exit)[0], 0);
      const dir = `${config}.tokens`;
      const [token] = await readdir(dir);
      const path = join(dir, token);
      const credentials = JSON.parse(await readFile(path, "utf8"));
      assert.equal(credentials.refresh, "fixture-refresh");
      await writeFile(path, JSON.stringify({ ...credentials, expiresAt: 1 }));
      const refresh = spawn(
        process.execPath,
        [
          "--import",
          filePath("upstream-fixture.ts"),
          "--input-type=module",
          "-e",
          `import assert from 'node:assert/strict';
       import { authFor } from ${JSON.stringify(new URL("oauth.ts", import.meta.url).href)};
       import { loadConfig } from ${JSON.stringify(new URL("config.ts", import.meta.url).href)};
       const file = process.argv[1];
       const auth = authFor(await loadConfig(file), file, "google");
       assert.deepEqual(await Promise.all([auth.token(), auth.token()]), ["fixture-renewed", "fixture-renewed"]);`,
          config,
        ],
        { stdio: "inherit" },
      );
      assert.equal((await once(refresh, "exit"))[0], 0);
      assert.equal(
        JSON.parse(await readFile(path, "utf8")).refresh,
        "fixture-rotated",
      );
    } finally {
      child.kill();
      await exit;
      await rm(directory, { recursive: true, force: true });
    }
  },
);
