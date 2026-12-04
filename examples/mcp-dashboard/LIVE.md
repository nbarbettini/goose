# Connect live accounts

Build and start the branch using the [clean-machine guide](README.md). The
dashboard renders the live accounts you configure. You can connect them one
at a time, and keep using the mock demo by launching without `--config`.

## Create a local configuration

On macOS or Linux, run from `examples/mcp-dashboard`:

```bash
mkdir -p "$HOME/.goose-dashboard"
chmod 700 "$HOME/.goose-dashboard"
cp -i live.config.example.json "$HOME/.goose-dashboard/config.json"
chmod 600 "$HOME/.goose-dashboard/config.json"
```

On Windows, copy the sample to a private directory under your user profile.
Keep only the account sections you want to use, and replace their placeholders.
Set `timeZone` to your IANA time zone. Keep this file and its adjacent
`config.json.tokens` directory in your private user directory. OAuth
credentials are stored there and refreshed automatically when the provider
issues a refresh token. On Unix the sign-in command creates token files with
mode `0600`. On Windows the files inherit the directory's access permissions.

Run this command once per OAuth account, replacing the account name and
using the absolute path to your configuration:

```bash
npm run sign-in -- google --config "$HOME/.goose-dashboard/config.json"
```

Open the printed URL in your browser on the same machine, pick the account,
and return to the terminal after consent. The command listens on loopback port
17652 for the callback. Sign in to each account separately. If an access grant
expires or is revoked, repeat sign-in. As an alternative to this flow, you can
set `tokenEnv` to the name of an existing credential environment variable.
Make that variable available to the STDIO extension in Goose's extension
settings. The config stores the variable name.

### 1. Google Calendar and Tasks

1. In a Google Cloud project, follow the Calendar and Tasks MCP setup guides
   to enable both MCP services and their APIs. Configure the OAuth consent
   screen and create a **Desktop app** OAuth client. For an external app still
   in Testing, add yourself as a test user and expect refresh tokens to expire
   after seven days. [Calendar setup](https://developers.google.com/workspace/calendar/api/guides/configure-mcp-server) · [Tasks setup](https://developers.google.com/workspace/tasks/guides/configure-mcp-server)
2. Put the client ID and the client secret from the downloaded Desktop client
   credentials in `google`, then sign in as `google`. Google receives requests
   for `calendar.events.readonly` and `tasks.readonly`. The desktop redirect is
   `http://127.0.0.1:17652/oauth/callback`.
3. Use `calendars` to choose the primary calendar or explicit calendar IDs.
   `days` controls the upcoming window. Open tasks use their deadline when
   available and their scheduled date otherwise. An open task due today stays
   in Upcoming. Undated tasks are omitted.

Set `google.mode` to `api` to use the Calendar and Tasks REST APIs instead.
The Tasks REST API exposes date-only due dates. Each section shows up to 20 rows.

### 2. Linear Inbox and GitHub review requests

- **Linear** — Create a personal OAuth app with redirect
  `http://127.0.0.1:17652/oauth/callback`, enter its client ID, and sign in as
  `linear`. The CLI uses PKCE and the `read` scope as your user. Alternatively
  use a personal API key restricted to Read via `linear.tokenEnv`. The public
  GraphQL API returns the grouped Inbox. Set `unreadOnly: true` to exclude
  read groups. Rows are sorted by newest activity within the latest Inbox page.
  [Linear OAuth](https://linear.app/developers/oauth-2-0-authentication)
- **GitHub** — Register a GitHub App with the same callback URL, read access
  to pull requests, and access to the repositories you want in the queue.
  Install it on those repositories, add its **client ID** and client secret,
  and sign in as `github`. Set `login` to your GitHub username and optionally
  set `organization` to narrow the search. A supported personal access token
  via `github.tokenEnv` also works. A classic OAuth App can request the
  broader `repo` scope via `oauthRepoScope: true` if private repository access
  requires it. Prefer the repository-scoped GitHub App for testing.
  [GitHub App user sign-in](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app) · [GitHub MCP](https://github.com/github/github-mcp-server)
- The review queue uses GitHub's read-only MCP search for currently pending
  requests. Enable `includeTeamRequests` to also include teams you belong to.
  GitHub GraphQL supplies request timestamps where available. The dashboard
  labels any row sorted by PR update time instead. Set `github.mode` to
  `api` to use GitHub REST search with the same timestamp lookup.

### 3. Personal Slack channel

1. Create an internal Slack app in the personal workspace, enable access to
   Slack's official MCP server, and register a controlled **HTTPS** redirect
   URI ending in `/oauth/callback` that forwards to
   `http://127.0.0.1:17652/oauth/callback` on your machine. Put the public
   callback URL in `redirectUri`. The local process handles the callback
   state and token exchange. A workspace admin may need to approve the app.
   [Slack MCP authorization](https://docs.slack.dev/ai/slack-mcp-server/)
2. Set `workspaceId`, `workspaceUrl`, and `channelId`. Your Slack user must
   have access to that channel or DM. Use a channel link to find the channel
   ID and the Slack client URL to find the workspace ID. Sign in as
   `slackPersonal`. The dashboard uses the configured channel ID for history,
   and verifies the token belongs to the configured workspace before reading.

For straightforward local testing without an HTTPS callback, set
`slackPersonal.mode` to `api`, remove its HTTPS `redirectUri`, and enable
PKCE on the Slack app. Use `http://localhost:17652/oauth/callback` as the Slack
redirect URI. The dashboard then uses the Slack Web API with a user token.
Use `scopes` to narrow the grant to the corresponding channel type, such as
`groups:history` for a private channel or `im:history` for a direct message.
[Slack desktop PKCE setup](https://docs.slack.dev/authentication/using-pkce/)

### 4. Work Slack

Create a separate work Slack app and follow the same MCP OAuth steps with
`slackWork`. Set `userId` to your work profile's member ID. The default
grant covers search and history for channels and DMs you can access. You can
narrow the approved read scopes with `scopes`. For the API fallback, use
`mode: "api"` and the Slack PKCE setup above. That mode uses the user-token
`search:read` scope for message search.

The mentions panel shows recent search results. The tracked-threads panel
checks a bounded set of threads discovered from recent mentions or your
participation, plus any thread roots you add to `trackedThreads`. Specify each
root as `{ "channelId": "C123", "timestamp": "1786889000.000001" }`.
It uses Slack's thread read-state fields where available and labels missing
read state explicitly. Both work panels link to Slack Activity for the
workspace-wide queue. [Slack Activity](https://slack.com/help/articles/19693583638803-Get-your-work-done-from-the-Activity-view) · [Thread replies API](https://docs.slack.dev/reference/methods/conversations.replies/)

## Open the live dashboard

In Goose's STDIO extension command, append `--config` and the quoted absolute
path to your config file. For example:

```text
"/path/to/node" "/path/to/goose/examples/mcp-dashboard/server.ts" --config "/path/to/config.json"
```

Save the extension, open **Apps → Dashboard**, and pin it. If you edited the
command or configuration while the dashboard was open, quit and relaunch
Goose to start the server with the new configuration.

The browser sandbox receives snapshot rows, source status, and links.
Provider requests and credentials stay in the local STDIO server. The first
read can take a few seconds. A failed source keeps its last successful rows,
and status is shown per section. Any read performed by an upstream MCP is a
programmatic server call. Goose still refreshes the snapshot without a model
turn or a chat tool call.

Run `npm test` for a stdio integration test with controlled provider
responses and a local OAuth callback test. For an account-level smoke test,
verify one event, one open task, one Linear notification, one pending review,
and one message in each Slack workspace. Read a tracked thread in Slack and
check that its unread row clears after refresh if Slack exposes the cursor.
