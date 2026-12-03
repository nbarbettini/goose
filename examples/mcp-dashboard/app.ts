import { App, PostMessageTransport } from "@modelcontextprotocol/ext-apps";
import { SNAPSHOT_URI, type DashboardRow, type Snapshot } from "./snapshot.ts";

const app = new App(
  { name: "Dashboard", version: "1.0.0" },
  { availableDisplayModes: ["fullscreen"] },
);
const transport = new PostMessageTransport(window.parent, window.parent);
const lifetime = new AbortController();
const refreshButton = document.querySelector<HTMLButtonElement>("#refresh")!;
const status = document.querySelector("#status")!;
const interval = 30_000;
let timer: ReturnType<typeof setInterval> | undefined;
let pending = false;
let connected = false;
let disposed = false;
let visible = false;
let lastUpdated: number | undefined;
let stale = false;

function showStatus() {
  const time =
    lastUpdated === undefined
      ? undefined
      : new Date(lastUpdated).toLocaleTimeString();
  status.textContent = stale
    ? time
      ? `Stale · Last updated ${time} · waiting for server`
      : "Waiting for server"
    : time
      ? `Last updated ${time}`
      : "Connecting…";
}

function renderRows(id: string, rows: DashboardRow[]) {
  const list = document.querySelector(`#${id}`)!;
  list.replaceChildren(
    ...rows.map(({ title, detail }) => {
      const item = document.createElement("li");
      const label = document.createElement("strong");
      const secondary = document.createElement("span");
      label.textContent = title;
      secondary.textContent = detail;
      item.append(label, secondary);
      return item;
    }),
  );
  if (rows.length === 0) list.textContent = "None";
}

async function refresh() {
  if (!visible || pending || disposed) return;
  pending = true;
  refreshButton.disabled = true;
  try {
    const { contents } = await app.readServerResource(
      { uri: SNAPSHOT_URI },
      { timeout: 25_000, signal: lifetime.signal },
    );
    const content = contents.find(
      (entry) => entry.uri === SNAPSHOT_URI && "text" in entry,
    );
    if (!content || !("text" in content)) throw new Error("Missing snapshot");
    const snapshot: Snapshot = JSON.parse(content.text);
    if (disposed) return;
    renderRows("calendar", snapshot.calendar);
    renderRows("unread", snapshot.unread);
    renderRows("reviews", snapshot.reviews);
    lastUpdated = Date.parse(snapshot.updatedAt);
    stale = false;
  } catch {
    stale = true;
  } finally {
    pending = false;
    if (!disposed) {
      refreshButton.disabled = !visible;
      showStatus();
    }
  }
}

function syncVisibility() {
  const size = app.getHostContext()?.containerDimensions;
  const next =
    connected &&
    !document.hidden &&
    !!size &&
    (!("width" in size) || size.width > 0) &&
    (!("height" in size) || size.height > 0);
  if (next === visible || disposed) return;
  visible = next;
  refreshButton.disabled = !visible || pending;
  clearInterval(timer);
  if (visible) {
    void refresh();
    timer = setInterval(() => {
      if (
        lastUpdated !== undefined &&
        Date.now() - lastUpdated > interval * 2
      ) {
        stale = true;
        showStatus();
      }
      void refresh();
    }, interval);
  }
}

function dispose() {
  disposed = true;
  lifetime.abort();
  clearInterval(timer);
  document.removeEventListener("visibilitychange", syncVisibility);
}

app.onhostcontextchanged = syncVisibility;
app.onteardown = async () => {
  dispose();
  return {};
};
document.addEventListener("visibilitychange", syncVisibility);
window.addEventListener(
  "pagehide",
  () => {
    dispose();
    void transport.close();
  },
  { once: true },
);
refreshButton.addEventListener("click", () => void refresh());
void app
  .connect(transport)
  .then(() => {
    connected = true;
    syncVisibility();
  })
  .catch(() => {
    stale = true;
    showStatus();
  });
