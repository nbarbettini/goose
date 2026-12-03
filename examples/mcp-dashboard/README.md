# MCP Apps dashboard demo

This TypeScript stdio server serves a self-contained Dashboard at `ui://dashboard/main`
and a JSON snapshot at `dashboard://me/snapshot`. Each snapshot read advances the
mock data. The app runs in Goose’s MCP Apps sandbox and updates the existing view
through the resource bridge.

## Run in Goose

1. With Node.js 22.18+ on the machine running the Goose backend, run
   `npm ci && npm run build` in this directory.
2. Run the desktop and backend from this branch. From the repository root,
   `source bin/activate-hermit` and `just run-ui` build and launch Goose.
3. In **Extensions**, add and enable a **Standard IO (STDIO)** extension. Use the name
   `Dashboard Demo`, and set its command to
   `/absolute/path/to/node /absolute/path/to/examples/mcp-dashboard/server.ts`.
   Goose starts the server over stdio. On a fresh profile, **Browse Apps** on
   the welcome screen opens the sidebar without configuring a model.
4. In **Apps**, launch **Dashboard** and click **Pin**. Quit Goose and open it
   again. **Dashboard** is selected when Goose starts at its normal home route.
   You can return to it from the sidebar and use **Unpin** to remove startup
   restoration. Goose stores one pin per desktop profile.

## Verify

- Run `npm test` here to test actual MCP discovery, HTML reads and changing
  snapshots over stdio.
- In Goose, check that the inbox changes on **Refresh** and again within 30
  seconds with the dashboard visible. Switch to a chat and back. The app keeps
  its iframe and refreshes when shown again.
- To simulate an outage, temporarily move the demo’s `dist/app.js` aside and
  terminate only the demo's `node …/server.ts` process. Refresh to see the stale
  state. Restore the file and let the next visible poll reconnect. The pin stays
  in place, and the existing view updates. Quitting Goose during the outage also
  retains the pin. On relaunch, the host retries loading the view.

The dashboard protocol traffic consists of resource discovery and reads. The demo
registers zero tools and needs no model account, third-party credentials or
network access after dependency installation.

## Replace the mock data

Replace the providers in `snapshot.ts` and await them in the JSON resource
handler in `server.ts`. Fetch events for today in the user’s time zone, up to
10 unread emails sorted newest first, and open GitHub pull requests with an
outstanding review request for the authenticated user. Return the same
`Snapshot` shape and set `updatedAt` after the data has been collected. Keep
credentials on the MCP server. The app renders data as text and reads it through
the same server-scoped bridge.
