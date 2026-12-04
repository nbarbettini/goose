# MCP Apps dashboard demo

This TypeScript stdio server serves a self-contained Dashboard at `ui://dashboard/main`
and a JSON snapshot at `dashboard://me/snapshot`. Each snapshot read advances the
mock data. The app runs in Goose’s MCP Apps sandbox and updates the existing view
through the resource bridge.

To use real accounts, follow the [live provider setup guide](LIVE.md) after
building the demo.

## Start from a clean machine

Build Goose Desktop and its local backend from this branch. When the desktop
opens, it starts the backend for you. It also starts the demo MCP server once
you enable the extension. The demo works without an AI provider or credentials.

### 1. Install the system build tools

- **macOS** — Run `xcode-select --install` in Terminal and finish the install
  before continuing. This provides Git and the native build tools.
- **Debian 13 or Ubuntu 24.04** — Run the commands below in a terminal in a
  graphical desktop session. On older Debian or Ubuntu releases, use
  `libgtk-3-0` and `libasound2` in place of their `t64` variants.

  ```bash
  sudo apt-get update
  sudo apt-get install -y git curl ca-certificates build-essential pkg-config \
    libssl-dev libdbus-1-dev libxcb1-dev dpkg-dev fakeroot \
    libgtk-3-0t64 libasound2t64 libnss3 libgbm1 libxss1
  ```

The commands below use Bash or Zsh. For native Windows, see the
[Windows setup](#native-windows) below.

### 2. Clone the branch and build the demo

Run these commands in one terminal. The repository's Hermit bootstrap prepares
the pinned Rust, Node.js, pnpm, and build tools on first use.

```bash
git clone --branch mcp-app-dashboard https://github.com/nbarbettini/goose.git
cd goose
source bin/activate-hermit

cd examples/mcp-dashboard
npm ci
npm run build
printf '"%s" "%s/server.ts"\n' "$(node -p 'process.execPath')" "$PWD"
cd ../..
```

Copy the line printed by `printf`. It is the extension command you will paste
into Goose, with absolute paths to Node and the demo script.

### 3. Build and open Goose Desktop

From the repository root in the same terminal, run:

```bash
cargo build --locked -p goose-cli --bin goose --no-default-features \
  --features acp-http,rustls-tls,platform-apps
export GOOSE_BINARY="$PWD/target/debug/goose"
cd ui/desktop
pnpm install --frozen-lockfile
pnpm run start-gui
```

The first build downloads dependencies and can take several minutes. The
selected backend features are enough to run the dashboard and avoid building
the local-inference engine. To reopen Goose from a new terminal, activate
Hermit from the repository root again, set `GOOSE_BINARY` as above, then run
`pnpm run start-gui` from `ui/desktop`. The existing build can be reused.

### 4. Add and pin the dashboard

1. On the welcome screen, click **Browse Apps** to open the sidebar.
2. Open **Extensions → Add custom extension**. Set the name to `Dashboard Demo`
   and choose **Standard IO (STDIO)**.
3. Paste the command from step 2 into **Command**, save, and make sure the
   extension is enabled.
4. Open **Apps**, launch **Dashboard**, and click **Pin**. Quit Goose normally
   and run the desktop launch command again. **Dashboard** opens at startup.
   Use **Unpin** to remove startup restoration.

### Native Windows

Install Git, Visual Studio Build Tools with the **Desktop development with C++**
workload, Rust via rustup with the MSVC toolchain, Node.js 24.22.3, CMake,
and Protocol Buffers (`protoc`). Make sure they are on `PATH` in a
Developer PowerShell, then run:

```powershell
npm.cmd install --global pnpm@10.30.3
git clone --branch mcp-app-dashboard https://github.com/nbarbettini/goose.git
Set-Location goose
Set-Location examples/mcp-dashboard
npm.cmd ci
npm.cmd run build
'"{0}" "{1}"' -f (node -p 'process.execPath'), (Join-Path $PWD.Path 'server.ts')
Set-Location ../..

cargo build --locked -p goose-cli --bin goose --no-default-features --features acp-http,rustls-tls,platform-apps
$env:GOOSE_BINARY = (Resolve-Path target/debug/goose.exe).Path
Set-Location ui/desktop
pnpm.cmd install --frozen-lockfile
pnpm.cmd run start-gui
```

Copy the printed command and follow [step 4](#4-add-and-pin-the-dashboard).
The Electron verification for this demo ran on Linux.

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
