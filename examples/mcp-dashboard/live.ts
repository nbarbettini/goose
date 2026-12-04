import { setTimeout as delay } from "node:timers/promises";
import { SourceError } from "./clients.ts";
import type { AccountName, LiveConfig } from "./config.ts";
import { authFor } from "./oauth.ts";
import { readCalendar, readTasks } from "./google.ts";
import { readLinear, readReviews } from "./linear.ts";
import {
  readPersonalSlack,
  readTrackedThreads,
  readWorkMentions,
} from "./slack.ts";
import type { LiveSnapshot, Section } from "./snapshot.ts";

type Rows = Pick<Section, "rows" | "notice" | "link">;
type Slot = {
  sections: Section[];
  nextRead: number;
  pending?: Promise<void>;
  read?: () => Promise<Rows[]>;
};

const errors: Record<SourceError["reason"], string> = {
  "sign-in": "Sign in to refresh this source.",
  access: "Check account access and read permissions.",
  "rate-limit": "Provider rate limit reached. Retrying automatically.",
  unavailable: "Source unavailable. Retrying automatically.",
};

export async function refreshSlot(slot: Slot, now = Date.now()) {
  if (slot.pending || !slot.read || now < slot.nextRead) return slot.pending;
  const read = slot.read;
  slot.pending = (async () => {
    try {
      const results = await read();
      const updatedAt = new Date().toISOString();
      slot.sections = slot.sections.map(({ id, title }, index) => ({
        id,
        title,
        ...results[index],
        updatedAt,
      }));
      slot.nextRead = Date.now() + 25_000;
    } catch (error) {
      const reason =
        error instanceof SourceError ? error.reason : "unavailable";
      slot.sections = slot.sections.map((section) => ({
        ...section,
        notice: section.updatedAt
          ? `Stale · ${errors[reason]}`
          : errors[reason],
      }));
      slot.nextRead =
        Date.now() +
        Math.max(25_000, error instanceof SourceError ? error.retryAfterMs : 0);
    } finally {
      slot.pending = undefined;
    }
  })();
  return slot.pending;
}

export function createLiveSnapshot(config: LiveConfig, file: string) {
  const { timeZone, google, linear, github, slackPersonal, slackWork } = config;
  const slots: Slot[] = [];
  let discovered: NonNullable<LiveConfig["slackWork"]>["trackedThreads"] = [];
  function add(
    account: AccountName,
    sections: Array<[string, string]>,
    load: (token: string) => Promise<Rows[]>,
  ) {
    const auth = config[account] && authFor(config, file, account);
    slots.push({
      sections: sections.map(([id, title]) => ({
        id,
        title,
        rows: [],
        notice: auth
          ? "Connecting…"
          : "Set up this source in the dashboard config.",
      })),
      nextRead: 0,
      read: auth ? async () => load(await auth.token()) : undefined,
    });
  }

  add("google", [["calendar", "Upcoming calendar events"]], async (token) => [
    { rows: await readCalendar(google!, timeZone, token) },
  ]);
  add(
    "google",
    [
      ["overdue", "Overdue tasks"],
      ["upcoming", "Upcoming tasks"],
    ],
    async (token) => {
      const tasks = await readTasks(google!, timeZone, token);
      return [{ rows: tasks.overdue }, { rows: tasks.upcoming }];
    },
  );
  add("linear", [["linear", "Linear Inbox"]], async (token) => [
    await readLinear(linear!, token, timeZone),
  ]);
  add("github", [["reviews", "Pending review requests"]], async (token) => [
    await readReviews(github!, token, timeZone),
  ]);
  add(
    "slackPersonal",
    [["personal", "Personal Slack channel"]],
    async (token) => [await readPersonalSlack(slackPersonal!, token, timeZone)],
  );
  add(
    "slackWork",
    [["mentions", "Recent work Slack mentions"]],
    async (token) => [
      await readWorkMentions(slackWork!, token, timeZone, (threads) => {
        discovered = threads;
      }),
    ],
  );
  add(
    "slackWork",
    [["threads", "Tracked work Slack threads"]],
    async (token) => [
      await readTrackedThreads(slackWork!, token, timeZone, discovered),
    ],
  );

  return async (): Promise<LiveSnapshot> => {
    const controller = new AbortController();
    try {
      await Promise.race([
        Promise.all(slots.map((slot) => refreshSlot(slot))),
        delay(12_000, undefined, { signal: controller.signal }),
      ]);
    } finally {
      controller.abort();
    }
    return {
      mode: "live",
      updatedAt: new Date().toISOString(),
      sections: slots.flatMap((slot) => slot.sections),
    };
  };
}
