import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { SNAPSHOT_URI } from "./snapshot.ts";

test("discovers and reads the app and changing snapshots over MCP stdio", async () => {
  const client = new Client({ name: "demo-test", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("./server.ts", import.meta.url))],
  });
  try {
    await client.connect(transport);
    const { resources } = await client.listResources();
    const uri = "ui://dashboard/main";
    assert.equal(
      resources.find((resource) => resource.uri === uri)?.mimeType,
      "text/html;profile=mcp-app",
    );
    assert.ok(resources.some((resource) => resource.uri === SNAPSHOT_URI));
    assert.equal(client.getServerCapabilities()?.tools, undefined);
    const {
      contents: [html],
    } = await client.readResource({ uri });
    assert.ok("text" in html && typeof html.text === "string");
    assert.match(html.text, /Demo · mock data/);
    assert.match(html.text, /<script>/);

    async function snapshot() {
      const {
        contents: [data],
      } = await client.readResource({ uri: SNAPSHOT_URI });
      assert.ok("text" in data && typeof data.text === "string");
      return JSON.parse(data.text);
    }

    const first = await snapshot();
    const second = await snapshot();
    assert.equal(first.unread.length, 10);
    assert.notDeepEqual(first.calendar, second.calendar);
    assert.notDeepEqual(first.unread, second.unread);
    assert.notDeepEqual(first.reviews, second.reviews);
  } finally {
    await client.close();
  }
});
