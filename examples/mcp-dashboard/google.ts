import { z } from "zod";
import { bearer, endpoint, json, withMcp } from "./clients.ts";
import type { LiveConfig } from "./config.ts";
import type { DashboardRow } from "./snapshot.ts";

type Settings = NonNullable<LiveConfig["google"]>;
const calendarMcp = "https://calendarmcp.googleapis.com/mcp/v1";
const tasksMcp = "https://tasksmcp.googleapis.com/mcp/v1";
const dateTime = z.object({
  date: z.string().optional(),
  dateTime: z.string().optional(),
});
const eventsSchema = z.array(
  z.object({
    summary: z.string().optional(),
    start: dateTime.optional(),
    status: z.string().optional(),
    htmlLink: z.string().optional(),
  }),
);
const tasksSchema = z.array(
  z.object({
    title: z.string().optional(),
    completed: z.boolean().optional(),
    deleted: z.boolean().optional(),
    status: z.string().optional(),
    deadlineDate: z.string().optional(),
    scheduledDate: z.string().optional(),
    scheduledTime: z.string().optional(),
    due: z.string().optional(),
    link: z.string().optional(),
    webViewLink: z.string().optional(),
  }),
);

type Task = z.infer<typeof tasksSchema>[number];
type Event = z.infer<typeof eventsSchema>[number];

async function pages<T>(
  key: string,
  schema: z.ZodType<T[]>,
  read: (pageToken: string) => Promise<unknown>,
  limit = Infinity,
): Promise<T[]> {
  let cursor = "";
  const seen = new Set<string>();
  const rows: T[] = [];
  do {
    if (seen.has(cursor)) throw new Error("Repeated Google page token");
    seen.add(cursor);
    const payload = z.record(z.string(), z.unknown()).parse(await read(cursor));
    if (
      !(key in payload) &&
      !("nextPageToken" in payload) &&
      Object.keys(payload).length === 0
    )
      break;
    rows.push(...schema.parse(payload[key] ?? []));
    cursor = z.string().optional().parse(payload.nextPageToken) ?? "";
  } while (cursor && rows.length < limit);
  return rows;
}

function localDate(now: Date, timeZone: string) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function dayPlus(day: string, days: number) {
  return new Date(Date.parse(day) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

export function calendarRows(
  events: Event[],
  timeZone: string,
): DashboardRow[] {
  const clock = new Intl.DateTimeFormat(undefined, {
    timeZone,
    dateStyle: "medium",
    timeStyle: "short",
  });
  return events
    .flatMap((event) => {
      const start = event.start?.dateTime;
      const day = event.start?.date;
      if (event.status === "cancelled" || (!start && !day)) return [];
      if (start && !Number.isFinite(Date.parse(start))) return [];
      const sort = start
        ? `${localDate(new Date(start), timeZone)}T${new Intl.DateTimeFormat(
            "en-GB",
            {
              timeZone,
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
              hourCycle: "h23",
            },
          ).format(new Date(start))}`
        : day!;
      return [
        {
          sort,
          row: {
            title: event.summary || "Calendar event",
            detail: start ? clock.format(new Date(start)) : `${day} · All day`,
            url: event.htmlLink,
          },
        },
      ];
    })
    .sort((a, b) => a.sort.localeCompare(b.sort))
    .slice(0, 20)
    .map(({ row }) => row);
}

export function taskRows(
  tasks: Task[],
  timeZone: string,
  days: number,
  now = new Date(),
) {
  const today = localDate(now, timeZone);
  const end = dayPlus(today, days);
  const overdue: DashboardRow[] = [];
  const upcoming: DashboardRow[] = [];
  const dated = tasks
    .flatMap((task) => {
      const day =
        task.deadlineDate || task.scheduledDate || task.due?.slice(0, 10);
      if (
        task.completed ||
        task.deleted ||
        task.status === "completed" ||
        !day ||
        !/^\d{4}-\d{2}-\d{2}$/.test(day)
      )
        return [];
      const detail = task.deadlineDate
        ? `Due ${day}`
        : task.scheduledTime
          ? `${day} at ${task.scheduledTime.slice(0, 5)}`
          : day;
      return [
        {
          day,
          time: task.scheduledTime ?? "",
          row: {
            title: task.title || "Untitled task",
            detail,
            url: task.link ?? task.webViewLink,
          },
        },
      ];
    })
    .sort((a, b) => a.day.localeCompare(b.day) || a.time.localeCompare(b.time));
  for (const { day, row } of dated) {
    if (day < today) overdue.push(row);
    else if (day <= end) upcoming.push(row);
  }
  return { overdue: overdue.slice(0, 20), upcoming: upcoming.slice(0, 20) };
}

export async function readCalendar(
  settings: Settings,
  timeZone: string,
  token: string,
) {
  const now = new Date();
  const today = localDate(now, timeZone);
  const endDay = dayPlus(today, settings.days + 1);
  const events =
    settings.mode === "mcp"
      ? await withMcp(calendarMcp, token, async (call) =>
          (
            await Promise.all(
              settings.calendars.map((calendarId) =>
                pages(
                  "events",
                  eventsSchema,
                  (pageToken) =>
                    call("list_events", {
                      calendarId,
                      timeZone,
                      endTime: `${endDay}T00:00:00`,
                      orderBy: "startTime",
                      pageSize: 30,
                      ...(pageToken ? { pageToken } : {}),
                    }),
                  30,
                ),
              ),
            )
          ).flat(),
        )
      : (
          await Promise.all(
            settings.calendars.map((calendarId) =>
              pages(
                "items",
                eventsSchema,
                (pageToken) =>
                  json(
                    endpoint(
                      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`,
                      {
                        timeMin: now.toISOString(),
                        timeMax: new Date(
                          now.getTime() + settings.days * 86_400_000,
                        ).toISOString(),
                        timeZone,
                        singleEvents: "true",
                        orderBy: "startTime",
                        maxResults: "30",
                        ...(pageToken ? { pageToken } : {}),
                      },
                    ),
                    { headers: bearer(token) },
                  ),
                30,
              ),
            ),
          )
        ).flat();
  return calendarRows(events, timeZone);
}

export async function readTasks(
  settings: Settings,
  timeZone: string,
  token: string,
) {
  const tasks =
    settings.mode === "mcp"
      ? await withMcp(tasksMcp, token, (call) =>
          pages("tasks", tasksSchema, (pageToken) =>
            call("list_tasks", {
              filter: { state: "UNCOMPLETED" },
              pageSize: 100,
              ...(pageToken ? { pageToken } : {}),
            }),
          ),
        )
      : await readRestTasks(token);
  return taskRows(tasks, timeZone, settings.days);
}

async function readRestTasks(token: string) {
  const headers = bearer(token);
  const signal = AbortSignal.timeout(16_000);
  const lists = await pages(
    "items",
    z.array(z.object({ id: z.string() })),
    (pageToken) =>
      json(
        endpoint("https://tasks.googleapis.com/tasks/v1/users/@me/lists", {
          pageToken,
        }),
        { headers, signal },
      ),
  );
  const tasks: Task[] = [];
  for (const { id } of lists) {
    tasks.push(
      ...(await pages("items", tasksSchema, (pageToken) =>
        json(
          endpoint(
            `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(id)}/tasks`,
            {
              showCompleted: "false",
              showAssigned: "true",
              maxResults: "100",
              pageToken,
            },
          ),
          { headers, signal },
        ),
      )),
    );
  }
  return tasks;
}
