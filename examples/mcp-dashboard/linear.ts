import { z } from "zod";
import { bearer, endpoint, json, SourceError, withMcp } from "./clients.ts";
import type { LiveConfig } from "./config.ts";
import type { DashboardRow } from "./snapshot.ts";

async function graphql(
  url: string,
  authorization: string,
  query: string,
  variables: object,
) {
  const result = z
    .object({ data: z.unknown(), errors: z.array(z.unknown()).optional() })
    .parse(
      await json(url, {
        method: "POST",
        headers: {
          Authorization: authorization,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ query, variables }),
      }),
    );
  if (result.errors?.length || !result.data)
    throw new SourceError("unavailable");
  return result.data;
}

const notificationQuery = `query DashboardInbox($unread: Boolean!) {
  organization { urlKey }
  inboxNotifications(first: 30, unreadOnly: $unread) {
    nodes {
      id type createdAt updatedAt readAt actor { name }
      ... on IssueNotification { entity: issue { title url } }
      ... on PullRequestNotification { pullRequestId }
    }
  }
}`;

const notifications = z.object({
  organization: z.object({ urlKey: z.string() }),
  inboxNotifications: z.object({
    nodes: z.array(
      z.object({
        type: z.string(),
        createdAt: z.string(),
        updatedAt: z.string(),
        readAt: z.string().nullable(),
        actor: z.object({ name: z.string() }).nullable(),
        entity: z.object({ title: z.string(), url: z.string() }).optional(),
      }),
    ),
  }),
});

export async function readLinear(
  settings: NonNullable<LiveConfig["linear"]>,
  token: string,
  timeZone: string,
) {
  const data = notifications.parse(
    await graphql(
      "https://api.linear.app/graphql",
      settings.tokenEnv && settings.tokenKind === "api-key"
        ? token
        : `Bearer ${token}`,
      notificationQuery,
      { unread: settings.unreadOnly },
    ),
  );
  const inbox = `https://linear.app/${encodeURIComponent(data.organization.urlKey)}/inbox`;
  const rows = data.inboxNotifications.nodes
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .map((entry) => {
      const event = entry.type
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .toLowerCase();
      return {
        title:
          entry.entity?.title ??
          (entry.type === "pullRequestReviewRequested"
            ? "Pull request review requested"
            : event),
        detail: [
          entry.readAt ? "" : "Unread",
          entry.entity ? event : "",
          entry.actor?.name,
          formatTime(entry.updatedAt, timeZone),
        ]
          .filter(Boolean)
          .join(" · "),
        url: entry.entity?.url ?? inbox,
      };
    });
  return { rows, link: inbox };
}

function formatTime(value: string, timeZone: string) {
  const time = new Date(value);
  return Number.isFinite(time.getTime())
    ? new Intl.DateTimeFormat(undefined, {
        timeZone,
        dateStyle: "medium",
        timeStyle: "short",
      }).format(time)
    : "";
}

const pullRequests = z.object({
  items: z.array(
    z.object({
      title: z.string(),
      html_url: z.string(),
      updated_at: z.string(),
    }),
  ),
});

function reviewTimelineQuery(urls: string[]) {
  const variables = Object.fromEntries(
    urls.map((url, index) => [`url${index}`, url]),
  );
  const fields = urls.map(
    (_, index) => `pr${index}: resource(url: $url${index}) {
    ... on PullRequest {
      reviewRequests(first: 100) { nodes { requestedReviewer {
        ... on User { login } ... on Team { slug organization { login } }
      } } }
      timelineItems(last: 50, itemTypes: [REVIEW_REQUESTED_EVENT]) {
        nodes { ... on ReviewRequestedEvent { createdAt requestedReviewer {
          ... on User { login } ... on Team { slug organization { login } }
        } } }
      }
    }
  }`,
  );
  const args = Object.keys(variables)
    .map((key) => `$${key}: URI!`)
    .join(", ");
  return {
    query: `query DashboardReviewTimes(${args}) { ${fields.join("\n")} }`,
    variables,
  };
}

const reviewer = z.object({
  login: z.string().optional(),
  slug: z.string().optional(),
  organization: z.object({ login: z.string() }).optional(),
});
const reviewTimes = z.record(
  z.string(),
  z
    .object({
      reviewRequests: z.object({
        nodes: z.array(
          z.object({ requestedReviewer: reviewer.nullable() }).nullable(),
        ),
      }),
      timelineItems: z.object({
        nodes: z.array(
          z
            .object({
              createdAt: z.string(),
              requestedReviewer: reviewer.nullable(),
            })
            .nullable(),
        ),
      }),
    })
    .nullable(),
);

function reviewerKey(value: z.infer<typeof reviewer> | null | undefined) {
  return (
    value?.login ??
    (value?.slug && value.organization
      ? `${value.organization.login}/${value.slug}`
      : "")
  ).toLowerCase();
}

export async function readReviews(
  settings: NonNullable<LiveConfig["github"]>,
  token: string,
  timeZone: string,
) {
  const base = `is:open is:pr${settings.organization ? ` org:${settings.organization}` : ""}`;
  const queries = [`${base} user-review-requested:${settings.login}`];
  if (settings.includeTeamRequests)
    queries.push(`${base} team-review-requested-user:${settings.login}`);
  const responses =
    settings.mode === "mcp"
      ? await withMcp(
          "https://api.githubcopilot.com/mcp/x/pull_requests/readonly",
          token,
          async (call) =>
            Promise.all(
              queries.map((query) =>
                call("search_pull_requests", {
                  query,
                  sort: "updated",
                  order: "desc",
                  perPage: 30,
                  fields: ["title", "html_url", "updated_at"],
                }),
              ),
            ),
        )
      : await Promise.all(
          queries.map((q) =>
            json(
              endpoint("https://api.github.com/search/issues", {
                q,
                sort: "updated",
                order: "desc",
                per_page: "30",
              }),
              { headers: bearer(token) },
            ),
          ),
        );
  const prs = [
    ...new Map(
      responses.flatMap((response, index) =>
        pullRequests
          .parse(response)
          .items.map(
            (pr) => [pr.html_url, { ...pr, team: index === 1 }] as const,
          ),
      ),
    ).values(),
  ];
  let byUrl = new Map<string, string>();
  if (prs.length) {
    try {
      const { query, variables } = reviewTimelineQuery(
        prs.map((pr) => pr.html_url),
      );
      const live = reviewTimes.parse(
        await graphql(
          "https://api.github.com/graphql",
          `Bearer ${token}`,
          query,
          variables,
        ),
      );
      byUrl = new Map(
        prs.flatMap((pr, index) => {
          const node = live[`pr${index}`];
          if (!node) return [];
          const pending = node.reviewRequests.nodes.map((item) =>
            reviewerKey(item?.requestedReviewer),
          );
          // Team membership is implicit in the search. Timestamp attribution is
          // exact only for direct requests or when one pending team is possible.
          const teams = pending.filter((key) => key.includes("/"));
          const login = settings.login.toLowerCase();
          const allowed = new Set([
            login,
            ...(pr.team && teams.length === 1 ? teams : []),
          ]);
          const events = node.timelineItems.nodes
            .flatMap((entry) => {
              const key = reviewerKey(entry?.requestedReviewer);
              return entry && pending.includes(key) && allowed.has(key)
                ? [entry.createdAt]
                : [];
            })
            .sort((a, b) => Date.parse(b) - Date.parse(a));
          return events.length ? [[pr.html_url, events[0]]] : [];
        }),
      );
    } catch {
      // Pending status still comes from GitHub search. Label the fallback clock.
    }
  }
  const rows: DashboardRow[] = prs
    .map((pr) => {
      const requestedAt = byUrl.get(pr.html_url);
      const time = requestedAt ?? pr.updated_at;
      return {
        time,
        row: {
          title: pr.title,
          detail: `${requestedAt ? "Requested" : "PR updated"} ${formatTime(time, timeZone)}`,
          url: pr.html_url,
        },
      };
    })
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time))
    .slice(0, 20)
    .map(({ row }) => row);
  return {
    rows,
    notice:
      byUrl.size < prs.length
        ? "Some request times are unavailable. Those rows use the PR’s last update."
        : undefined,
  };
}
