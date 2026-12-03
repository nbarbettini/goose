import { readFile } from "node:fs/promises";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  registerAppResource,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { mockSnapshot, SNAPSHOT_URI } from "./snapshot.ts";

const server = new McpServer({ name: "dashboard-demo", version: "1.0.0" });
const uiUri = "ui://dashboard/main";
const markup = await readFile(
  new URL("./dashboard.html", import.meta.url),
  "utf8",
);
const script = await readFile(
  new URL("./dist/app.js", import.meta.url),
  "utf8",
);
const html = markup.replace(
  "<!-- app -->",
  () => `<script>${script.replaceAll(/<\/script/gi, "<\\/script")}</script>`,
);

registerAppResource(
  server,
  "Dashboard",
  uiUri,
  {
    description:
      "Calendar, unread mail, and review requests with changing mock data",
  },
  async () => ({
    contents: [
      {
        uri: uiUri,
        mimeType: RESOURCE_MIME_TYPE,
        text: html,
        _meta: { ui: { prefersBorder: false } },
      },
    ],
  }),
);

let revision = 0;
server.registerResource(
  "Dashboard snapshot",
  SNAPSHOT_URI,
  { mimeType: "application/json" },
  async () => ({
    contents: [
      {
        uri: SNAPSHOT_URI,
        mimeType: "application/json",
        text: JSON.stringify(mockSnapshot(++revision)),
      },
    ],
  }),
);

await server.connect(new StdioServerTransport());
