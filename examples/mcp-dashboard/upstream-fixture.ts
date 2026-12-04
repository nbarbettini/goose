// Loaded only by the stdio integration test. Never forwards a fixture request.
const realFetch = globalThis.fetch;
let taskReads = 0;
const today = new Date().toISOString().slice(0, 10);
const msg = {
  ts: "1786889400.000001",
  thread_ts: "1786889000.000001",
  channel_id: "CCOMMON",
  text: "Dashboard mention",
};

globalThis.fetch = async (input, options) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname === "127.0.0.1") return realFetch(input, options);
  const headers = new Headers(options?.headers);
  const token = headers.get("Authorization");
  const response = (data: unknown, status = 200) =>
    Response.json(data, { status });
  function requires(expected: string) {
    if (token !== expected)
      throw new Error("Fixture received the wrong identity");
  }

  if (url.hostname === "mcp.slack.com" || url.pathname.includes("/mcp/")) {
    if (options?.method === "GET" || options?.method === "DELETE")
      return new Response(null, { status: 405 });
    const request = JSON.parse(String(options?.body));
    const reply = (result: unknown) =>
      response({ jsonrpc: "2.0", id: request.id, result });
    if (request.method === "initialize")
      return reply({
        protocolVersion: request.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "test-upstream", version: "1" },
      });
    if (request.method === "notifications/initialized")
      return new Response(null, { status: 202 });
    if (request.method !== "tools/call")
      throw new Error("Unexpected upstream request");
    const { name, arguments: args } = request.params;
    let value: unknown;
    if (
      url.hostname === "calendarmcp.googleapis.com" &&
      name === "list_events" &&
      args.calendarId === "primary"
    ) {
      requires("Bearer fixture-google");
      value = { events: [{ summary: "Team sync", start: { date: today } }] };
    } else if (
      url.hostname === "tasksmcp.googleapis.com" &&
      name === "list_tasks" &&
      args.filter.state === "UNCOMPLETED"
    ) {
      requires("Bearer fixture-google");
      taskReads++;
      value = {
        tasks: args.pageToken
          ? [{ title: "Upcoming task", scheduledDate: today }]
          : [
              {
                title: "Overdue task",
                scheduledDate: "2020-01-01",
                deadlineDate: "2021-01-01",
              },
            ],
        ...(args.pageToken ? {} : { nextPageToken: "p2" }),
      };
    } else if (
      url.hostname === "api.githubcopilot.com" &&
      name === "search_pull_requests" &&
      args.query.includes("user-review-requested:octocat")
    ) {
      requires("Bearer fixture-github");
      value = {
        items: [
          {
            title: "Earlier request",
            html_url: "https://github.com/work/test/pull/1",
            updated_at: "2026-10-10T20:00:00Z",
          },
          {
            title: "Newer request",
            html_url: "https://github.com/work/test/pull/2",
            updated_at: "2026-10-10T19:00:00Z",
          },
        ],
      };
    } else if (
      url.hostname === "mcp.slack.com" &&
      name === "slack_read_channel" &&
      args.channel_id === "CPERSONAL"
    ) {
      requires("Bearer fixture-personal");
      value = {
        messages: [
          { ...msg, channel_id: "CPERSONAL", text: "Personal message" },
        ],
      };
    } else if (
      url.hostname === "mcp.slack.com" &&
      name === "slack_search_public_and_private" &&
      args.content_types === "messages"
    ) {
      requires("Bearer fixture-work");
      value = { messages: args.query.startsWith("<@UWORK>") ? [msg] : [] };
    } else {
      throw new Error(`Fixture received an unexpected MCP tool: ${name}`);
    }
    return reply(
      taskReads > 0 && name === "list_tasks"
        ? { content: [{ type: "text", text: JSON.stringify(value) }] }
        : { content: [], structuredContent: value },
    );
  }

  if (
    url.hostname === "www.googleapis.com" &&
    url.pathname.endsWith("/calendars/primary/events")
  ) {
    requires("Bearer fixture-google");
    return response({
      items: [{ summary: "Team sync", start: { date: today } }],
    });
  }
  if (url.hostname === "tasks.googleapis.com") {
    requires("Bearer fixture-google");
    if (url.pathname.endsWith("/users/@me/lists"))
      return response({ items: [{ id: "list" }] });
    if (url.pathname.endsWith("/lists/list/tasks"))
      return response({
        items: [
          { title: "Overdue task", due: "2021-01-01T00:00:00Z" },
          { title: "Upcoming task", due: today },
        ],
      });
  }
  if (url.hostname === "api.github.com" && url.pathname === "/search/issues") {
    requires("Bearer fixture-github");
    return response({
      items: [
        {
          node_id: "A",
          title: "Earlier request",
          html_url: "https://github.com/work/test/pull/1",
          updated_at: "2026-10-10T20:00:00Z",
        },
        {
          node_id: "B",
          title: "Newer request",
          html_url: "https://github.com/work/test/pull/2",
          updated_at: "2026-10-10T19:00:00Z",
        },
      ],
    });
  }
  if (
    url.hostname === "slack.com" &&
    url.pathname === "/api/conversations.history"
  ) {
    requires("Bearer fixture-personal");
    if (url.searchParams.get("channel") !== "CPERSONAL")
      throw new Error("Wrong personal channel");
    return response({
      ok: true,
      messages: [{ ...msg, channel_id: "CPERSONAL", text: "Personal message" }],
    });
  }
  if (url.hostname === "slack.com" && url.pathname === "/api/search.messages") {
    requires("Bearer fixture-work");
    return response({
      ok: true,
      messages: {
        matches: url.searchParams.get("query")?.startsWith("<@UWORK>")
          ? [msg]
          : [],
      },
    });
  }
  if (url.hostname === "api.linear.app" && url.pathname === "/graphql") {
    requires("fixture-linear");
    const request = JSON.parse(String(options?.body));
    if (
      !request.query.includes("inboxNotifications") ||
      request.query.includes("mutation")
    )
      throw new Error("Wrong Linear query");
    return response({
      data: {
        organization: { urlKey: "work" },
        inboxNotifications: {
          nodes: [
            {
              type: "issueCommentMention",
              entity: {
                title: "Linear mention",
                url: "https://linear.app/work/issue/ABC-1",
              },
              createdAt: "2026-10-10T20:00:00Z",
              updatedAt: "2026-10-10T20:00:00Z",
              readAt: null,
              actor: null,
            },
          ],
        },
      },
    });
  }
  if (url.hostname === "api.github.com" && url.pathname === "/graphql") {
    requires("Bearer fixture-github");
    const request = JSON.parse(String(options?.body));
    if (
      !request.query.includes("ReviewRequestedEvent") ||
      !request.variables.url0
    )
      throw new Error("Wrong GitHub query");
    return response({
      data: Object.fromEntries(
        ["pr0", "pr1"].map((id, index) => [
          id,
          {
            reviewRequests: {
              nodes: [{ requestedReviewer: { login: "octocat" } }],
            },
            timelineItems: {
              nodes: [
                {
                  createdAt: `2026-10-10T1${index}:00:00Z`,
                  requestedReviewer: { login: "octocat" },
                },
              ],
            },
          },
        ]),
      ),
    });
  }

  if (url.hostname === "slack.com" && url.pathname === "/api/auth.test") {
    return response(
      token === "Bearer fixture-personal"
        ? { ok: true, team_id: "TPERSONAL", user_id: "UPERSONAL" }
        : { ok: true, team_id: "TWORK", user_id: "UWORK" },
    );
  }
  if (
    url.hostname === "slack.com" &&
    url.pathname === "/api/conversations.replies"
  ) {
    requires("Bearer fixture-work");
    return response({
      ok: true,
      messages: [
        { ...msg, ts: "1786889000.000001", last_read: "1786889100.000001" },
        { ...msg, user: "UOTHER", text: "Unread tracked reply" },
      ],
    });
  }
  if (url.hostname === "oauth2.googleapis.com" && url.pathname === "/token") {
    const body = options?.body as URLSearchParams;
    if (
      body.get("grant_type") === "refresh_token" &&
      body.get("refresh_token") === "fixture-refresh"
    ) {
      return response({
        access_token: "fixture-renewed",
        refresh_token: "fixture-rotated",
        expires_in: 3600,
      });
    }
    if (
      !body.get("code_verifier") ||
      body.get("code") !== "fixture-code" ||
      body.get("grant_type") !== "authorization_code"
    ) {
      throw new Error("Wrong authorization code exchange");
    }
    return response({
      access_token: "fixture-access",
      refresh_token: "fixture-refresh",
      expires_in: 3600,
    });
  }
  throw new Error(
    `Unexpected upstream host or path: ${url.hostname}${url.pathname}`,
  );
};
