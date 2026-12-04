import { z } from "zod";
import { bearer, endpoint, json, SourceError, withMcp } from "./clients.ts";
import type { LiveConfig } from "./config.ts";
import type { DashboardRow } from "./snapshot.ts";

type Personal = NonNullable<LiveConfig["slackPersonal"]>;
type Work = NonNullable<LiveConfig["slackWork"]>;
const slackMcp = "https://mcp.slack.com/mcp";
const channel = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
});
const message = z.object({
  ts: z.string().regex(/^\d+\.\d+$/),
  text: z.string().optional(),
  user: z.string().optional(),
  channel: z.union([channel, z.string()]).optional(),
  channel_id: z.string().optional(),
  channel_name: z.string().optional(),
  permalink: z.string().optional(),
  thread_ts: z
    .string()
    .regex(/^\d+\.\d+$/)
    .optional(),
  reply_count: z.number().optional(),
  unread_count: z.number().optional(),
  last_read: z
    .string()
    .regex(/^\d+\.\d+$/)
    .optional(),
});
const messages = z.array(message);
type Message = z.infer<typeof message>;

async function slackApi(
  method: string,
  token: string,
  params: Record<string, string> = {},
) {
  const result = z
    .object({ ok: z.boolean(), error: z.string().optional() })
    .passthrough()
    .parse(
      await json(endpoint(`https://slack.com/api/${method}`, params), {
        headers: bearer(token),
      }),
    );
  if (result.ok) return result;
  if (
    ["invalid_auth", "token_revoked", "token_expired", "not_authed"].includes(
      result.error ?? "",
    )
  ) {
    throw new SourceError("sign-in");
  }
  if (
    [
      "missing_scope",
      "no_permission",
      "channel_not_found",
      "not_in_channel",
    ].includes(result.error ?? "")
  ) {
    throw new SourceError("access");
  }
  if (result.error === "ratelimited")
    throw new SourceError("rate-limit", 60_000);
  throw new SourceError("unavailable");
}

export async function checkSlackIdentity(
  settings: Personal | Work,
  token: string,
) {
  const identity = z
    .object({ team_id: z.string(), user_id: z.string() })
    .parse(await slackApi("auth.test", token));
  if (
    settings.workspaceId !== identity.team_id ||
    ("userId" in settings && settings.userId !== identity.user_id)
  ) {
    throw new SourceError("access");
  }
}

function workspaceUrl(settings: Personal | Work, path: string) {
  return new URL(path, settings.workspaceUrl).href;
}

function conversationId(entry: Message) {
  return (
    entry.channel_id ??
    (typeof entry.channel === "string" ? entry.channel : entry.channel?.id)
  );
}

function link(settings: Personal | Work, ts: string, id?: string) {
  return id && /^[CGD][A-Z0-9]+$/.test(id)
    ? workspaceUrl(settings, `/archives/${id}/p${ts.replace(".", "")}`)
    : undefined;
}

function row(
  entry: Message,
  settings: Personal | Work,
  timeZone: string,
  channelId?: string,
): DashboardRow {
  const time = new Date(Number(entry.ts) * 1000);
  const channelName =
    entry.channel_name ??
    (typeof entry.channel === "object" ? entry.channel.name : undefined);
  return {
    title:
      entry.text
        ?.replace(/<https?:\/\/[^|>]+\|([^>]+)>/g, "$1")
        .slice(0, 500) || "Slack message",
    detail: [
      channelName ? `#${channelName}` : undefined,
      new Intl.DateTimeFormat(undefined, {
        timeZone,
        dateStyle: "medium",
        timeStyle: "short",
      }).format(time),
    ]
      .filter(Boolean)
      .join(" · "),
    url:
      entry.permalink ??
      link(settings, entry.ts, channelId ?? conversationId(entry)),
  };
}

export async function readPersonalSlack(
  settings: Personal,
  token: string,
  timeZone: string,
) {
  await checkSlackIdentity(settings, token);
  const response =
    settings.mode === "mcp"
      ? await withMcp(slackMcp, token, (call) =>
          call("slack_read_channel", {
            channel_id: settings.channelId,
            limit: 15,
          }),
        )
      : await slackApi("conversations.history", token, {
          channel: settings.channelId,
          limit: "15",
        });
  return {
    rows: z
      .object({ messages })
      .parse(response)
      .messages.sort((a, b) => Number(b.ts) - Number(a.ts))
      .slice(0, 15)
      .map((entry) => row(entry, settings, timeZone, settings.channelId)),
    link: workspaceUrl(settings, `/archives/${settings.channelId}`),
  };
}

const searchMatches = z.union([
  z
    .object({ messages: z.object({ matches: messages }) })
    .transform((data) => data.messages.matches),
  z.object({ messages }).transform((data) => data.messages),
  z.object({ results: messages }).transform((data) => data.results),
  z
    .object({ results: z.object({ messages }) })
    .transform((data) => data.results.messages),
]);

type ThreadRef = Work["trackedThreads"][number];

function threadRef(entry: Message): ThreadRef | undefined {
  const channelId = conversationId(entry);
  const timestamp =
    entry.thread_ts ?? (entry.reply_count ? entry.ts : undefined);
  if (channelId && /^[CGD][A-Z0-9]+$/.test(channelId) && timestamp)
    return { channelId, timestamp };
}

export async function readWorkMentions(
  settings: Work,
  token: string,
  timeZone: string,
  track: (threads: ThreadRef[]) => void,
) {
  await checkSlackIdentity(settings, token);
  const since = new Date(Date.now() - 7 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const mentionsQuery = `<@${settings.userId}> after:${since}`;
  const threadsQuery = `from:<@${settings.userId}> is:thread after:${since}`;
  const search = async (read: (query: string) => Promise<unknown>) => {
    const [mentions, participation] = await Promise.all([
      read(mentionsQuery).then((value) => searchMatches.parse(value)),
      read(threadsQuery)
        .then((value) => searchMatches.parse(value))
        .catch((error: unknown) => {
          if (error instanceof SourceError && error.reason === "rate-limit")
            throw error;
          return [];
        }),
    ]);
    const found = [...mentions, ...participation].sort(
      (a, b) => Number(b.ts) - Number(a.ts),
    );
    track(
      found.flatMap((entry) => {
        const ref = threadRef(entry);
        return ref ? [ref] : [];
      }),
    );
    return mentions;
  };
  const entries =
    settings.mode === "mcp"
      ? await withMcp(slackMcp, token, (call) =>
          search((query) =>
            call("slack_search_public_and_private", {
              query,
              content_types: "messages",
              sort: "timestamp",
              sort_dir: "desc",
              include_context: false,
            }),
          ),
        )
      : await search((query) =>
          slackApi("search.messages", token, {
            query,
            sort: "timestamp",
            sort_dir: "desc",
            count: "20",
          }),
        );
  return {
    rows: entries
      .sort((a, b) => Number(b.ts) - Number(a.ts))
      .slice(0, 20)
      .map((entry) => row(entry, settings, timeZone)),
    notice:
      "Search results from the last seven days. Open Slack Activity for its unread queue.",
    link: `https://app.slack.com/client/${settings.workspaceId}/activity`,
  };
}

export function trackedThreadState(entries: Message[], userId: string) {
  const [root, ...replies] = entries;
  if (!root) return undefined;
  const reply = replies
    .filter(
      (entry) =>
        entry.user !== userId &&
        (!root.last_read || Number(entry.ts) > Number(root.last_read)),
    )
    .sort((a, b) => Number(b.ts) - Number(a.ts))[0];
  if (root.unread_count === 0 || (root.last_read && !reply))
    return { confirmed: true };
  if (root.last_read || (root.unread_count ?? 0) > 0)
    return { confirmed: true, message: reply ?? root };
  return { confirmed: false, message: reply ?? root };
}

export async function readTrackedThreads(
  settings: Work,
  token: string,
  timeZone: string,
  discovered: ThreadRef[],
) {
  const activity = `https://app.slack.com/client/${settings.workspaceId}/activity`;
  const threads = [
    ...new Map(
      [...settings.trackedThreads, ...discovered].map((thread) => [
        `${thread.channelId}:${thread.timestamp}`,
        thread,
      ]),
    ).values(),
  ].slice(0, 10);
  if (!threads.length)
    return {
      rows: [],
      link: activity,
      notice:
        "Waiting for threads from work Slack search. You can also add threads in your dashboard config.",
    };
  await checkSlackIdentity(settings, token);
  const results = await Promise.allSettled(
    threads.map(async ({ channelId, timestamp }) => {
      // The conversation endpoint exposes the provider's read state for known threads.
      const data = z
        .object({ messages, has_more: z.boolean().optional() })
        .parse(
          await slackApi("conversations.replies", token, {
            channel: channelId,
            ts: timestamp,
            limit: "15",
          }),
        );
      const state = trackedThreadState(data.messages, settings.userId);
      if (
        data.has_more &&
        state?.confirmed &&
        !state.message &&
        data.messages[0]?.unread_count !== 0
      ) {
        return { confirmed: false, message: data.messages[0], channelId };
      }
      return { ...state, channelId };
    }),
  );
  const throttled = results.find(
    (result) =>
      result.status === "rejected" &&
      result.reason instanceof SourceError &&
      result.reason.reason === "rate-limit",
  );
  if (throttled?.status === "rejected") throw throttled.reason;
  if (
    results.every((result) => result.status === "rejected") &&
    results[0].status === "rejected"
  )
    throw results[0].reason;
  const entries = results.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : [],
  );
  const rows = entries
    .flatMap(({ confirmed, message: entry, channelId }) => {
      if (!entry) return [];
      const item = row(entry, settings, timeZone, channelId);
      return [
        {
          ts: entry.ts,
          row: {
            ...item,
            detail: `${confirmed ? "Unread" : "Read status unavailable"} · ${item.detail}`,
          },
        },
      ];
    })
    .sort((a, b) => Number(b.ts) - Number(a.ts))
    .map(({ row: item }) => item);
  return {
    rows,
    notice: results.some((result) => result.status === "rejected")
      ? "Some tracked threads could not be checked. Open Slack Activity for the full queue."
      : "Checks recent discovered and configured threads. Open Slack Activity for the full queue.",
    link: activity,
  };
}
