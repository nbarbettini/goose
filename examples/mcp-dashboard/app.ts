import { App, PostMessageTransport } from "@modelcontextprotocol/ext-apps";
import {
  SNAPSHOT_URI,
  type DashboardRow,
  type LiveSnapshot,
  type Snapshot,
} from "./snapshot.ts";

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

function safeLink(url?: string) {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" && !parsed.username && !parsed.password)
      return parsed.href;
  } catch {
    /* Invalid provider URLs are displayed as text. */
  }
}

function openLink(label: string, url?: string) {
  const href = safeLink(url);
  const element = document.createElement(href ? "a" : "strong");
  element.textContent = label;
  if (element instanceof HTMLAnchorElement && href) {
    element.href = href;
    element.addEventListener("click", (event) => {
      event.preventDefault();
      void app.openLink({ url: href }).catch(() => {});
    });
  }
  return element;
}

function renderRows(list: Element, rows: DashboardRow[]) {
  list.replaceChildren(
    ...rows.map(({ title, detail, url }) => {
      const item = document.createElement("li");
      const secondary = document.createElement("span");
      secondary.textContent = detail;
      item.append(openLink(title, url), secondary);
      return item;
    }),
  );
}

function renderLive(snapshot: LiveSnapshot) {
  document.querySelector("#mode")!.textContent = "Live dashboard";
  const grid = document.querySelector("#panels")!;
  const existing = new Map(
    [...grid.children].map((element) => [element.id, element]),
  );
  for (const {
    id,
    title,
    rows,
    updatedAt,
    notice,
    link,
  } of snapshot.sections) {
    let section = existing.get(id);
    if (!section) {
      section = document.createElement("section");
      section.id = id;
      section.append(
        document.createElement("h2"),
        document.createElement("p"),
        document.createElement("ul"),
        document.createElement("footer"),
      );
      grid.append(section);
    }
    const [heading, status, list, footer] = section.children;
    heading.textContent = title;
    status.textContent = [
      notice,
      updatedAt && `Updated ${new Date(updatedAt).toLocaleTimeString()}`,
    ]
      .filter(Boolean)
      .join(" · ");
    renderRows(list, rows);
    if (!rows.length && updatedAt) list.textContent = "None";
    footer.replaceChildren(
      ...(link ? [openLink("Open in service", link)] : []),
    );
    existing.delete(id);
  }
  for (const element of existing.values()) element.remove();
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
    const snapshot: Snapshot | LiveSnapshot = JSON.parse(content.text);
    if (disposed) return;
    if ("mode" in snapshot) renderLive(snapshot);
    else {
      renderRows(document.querySelector("#calendar")!, snapshot.calendar);
      renderRows(document.querySelector("#unread")!, snapshot.unread);
      renderRows(document.querySelector("#reviews")!, snapshot.reviews);
    }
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
