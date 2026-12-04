import { createHash, randomBytes } from "node:crypto";
import {
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { bearer, endpoint, json, SourceError } from "./clients.ts";
import type { AccountName, LiveConfig } from "./config.ts";

const tokenResult = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.coerce.number().positive().optional(),
});
const stored = z.object({
  access: z.string(),
  refresh: z.string().optional(),
  expiresAt: z.number().optional(),
});
type Credentials = z.infer<typeof stored>;
const callbackPort = 17652;
const callbackPath = "/oauth/callback";
const loopback = `http://127.0.0.1:${callbackPort}${callbackPath}`;

function service(config: LiveConfig, name: AccountName) {
  const account = config[name];
  if (!account) throw new Error("Account is missing from the config");
  const slack =
    name === "slackPersonal"
      ? config.slackPersonal
      : name === "slackWork"
        ? config.slackWork
        : undefined;
  const github = config.github;
  if (slack) {
    const isMcp = slack.mode === "mcp";
    const personalChannel = config.slackPersonal?.channelId;
    const history = personalChannel?.startsWith("D")
      ? "im:history"
      : "groups:history";
    const scopes =
      slack.scopes ??
      (name === "slackPersonal"
        ? ["channels:history", history]
        : [
            "channels:history",
            "groups:history",
            "im:history",
            "mpim:history",
            ...(isMcp
              ? [
                  "search:read.public",
                  "search:read.private",
                  "search:read.im",
                  "search:read.mpim",
                ]
              : ["search:read"]),
          ]);
    return {
      ...account,
      authorize: isMcp
        ? "https://slack.com/oauth/v2_user/authorize"
        : "https://slack.com/oauth/v2/authorize",
      exchange: isMcp
        ? "https://slack.com/api/oauth.v2.user.access"
        : "https://slack.com/api/oauth.v2.access",
      redirectUri:
        account.redirectUri ??
        `http://localhost:${callbackPort}${callbackPath}`,
      params: isMcp
        ? { scope: scopes.join(" "), team: slack.workspaceId }
        : { user_scope: scopes.join(","), team: slack.workspaceId },
      pkce: !isMcp,
      workspaceId: slack.workspaceId,
      slackRest: !isMcp,
    };
  }
  const providers = {
    google: {
      authorize: "https://accounts.google.com/o/oauth2/v2/auth",
      exchange: "https://oauth2.googleapis.com/token",
      params: {
        scope:
          "https://www.googleapis.com/auth/calendar.events.readonly https://www.googleapis.com/auth/tasks.readonly",
        access_type: "offline",
        prompt: "consent",
      },
    },
    linear: {
      authorize: "https://linear.app/oauth/authorize",
      exchange: "https://api.linear.app/oauth/token",
      params: { scope: "read", actor: "user" },
    },
    github: {
      authorize: "https://github.com/login/oauth/authorize",
      exchange: "https://github.com/login/oauth/access_token",
      params: github?.oauthRepoScope
        ? { scope: "repo" }
        : { scope: "offline_access" },
    },
  };
  if (name === "slackPersonal" || name === "slackWork")
    throw new Error("Missing Slack account");
  return {
    ...account,
    ...providers[name],
    pkce: true,
    redirectUri: account.redirectUri ?? loopback,
    workspaceId: undefined,
    slackRest: false,
  };
}

type Service = ReturnType<typeof service>;

async function exchange(
  provider: Service,
  values: Record<string, string>,
  before?: Credentials,
) {
  const secret = provider.clientSecret;
  const useSecret = secret && !provider.slackRest;
  const body = new URLSearchParams({
    client_id: provider.clientId!,
    ...values,
  });
  if (useSecret) body.set("client_secret", secret);
  const response = await fetch(provider.exchange, {
    method: "POST",
    headers: { Accept: "application/json" },
    body,
    redirect: "error",
    signal: AbortSignal.timeout(8_000),
  });
  if (response.status === 429) {
    void response.body?.cancel().catch(() => {});
    throw new SourceError(
      "rate-limit",
      (Number(response.headers.get("retry-after")) || 60) * 1000,
    );
  }
  const result: unknown = await response.json();
  if (response.status >= 500) throw new SourceError("unavailable");
  if (!response.ok) throw new SourceError("sign-in");
  const payload = z
    .object({ authed_user: z.unknown().optional() })
    .parse(result);
  const parsed = tokenResult.safeParse(payload.authed_user ?? result);
  if (!parsed.success) throw new SourceError("sign-in");
  const { access_token, refresh_token, expires_in } = parsed.data;
  return {
    access: access_token,
    refresh: refresh_token ?? before?.refresh,
    expiresAt: expires_in ? Date.now() + expires_in * 1000 : undefined,
  };
}

async function save(file: string, credentials: Credentials) {
  const tmp = `${file}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(credentials), {
      mode: 0o600,
      flag: "wx",
    });
    await rename(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
}

export function authFor(
  config: LiveConfig,
  configFile: string,
  name: AccountName,
) {
  const provider = service(config, name);
  const dir = `${configFile}.tokens`;
  const identity = createHash("sha256")
    .update(
      JSON.stringify([provider.clientId, provider.exchange, provider.params]),
    )
    .digest("hex")
    .slice(0, 16);
  const file = join(dir, `${name}-${identity}.json`);
  async function read() {
    try {
      return stored.parse(JSON.parse(await readFile(file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        throw new SourceError("sign-in");
      throw error;
    }
  }
  const valid = (value: Credentials) =>
    !value.expiresAt || value.expiresAt - Date.now() > 60_000;

  async function locked<T>(fn: () => Promise<T>) {
    await mkdir(dir, { mode: 0o700, recursive: true });
    const lock = `${file}.lock`;
    for (let attempt = 0; attempt < 30; attempt++) {
      let handle;
      try {
        handle = await open(lock, "wx", 0o600);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const lockStat = await stat(lock).catch(() => undefined);
        if (lockStat && Date.now() - lockStat.mtimeMs > 120_000) {
          // An interrupted refresh leaves a lock behind. Keep the recovery manual
          // so one process cannot remove another process's newly acquired lock.
          throw new Error("Stale OAuth refresh lock");
        }
        await delay(150);
        continue;
      }
      try {
        return await fn();
      } finally {
        await handle.close();
        await rm(lock, { force: true });
      }
    }
    throw new SourceError("unavailable");
  }

  return {
    async token() {
      if (provider.tokenEnv) {
        const value = process.env[provider.tokenEnv];
        if (!value) throw new SourceError("sign-in");
        return value;
      }
      const current = await read();
      if (valid(current)) return current.access;
      return locked(async () => {
        const latest = await read();
        if (valid(latest)) return latest.access;
        if (!latest.refresh) throw new SourceError("sign-in");
        const next = await exchange(
          provider,
          { grant_type: "refresh_token", refresh_token: latest.refresh },
          latest,
        );
        await save(file, next);
        return next.access;
      });
    },
    async signIn() {
      if (
        provider.tokenEnv ||
        !provider.clientId ||
        ((!provider.pkce || name === "github") && !provider.clientSecret)
      ) {
        throw new Error(
          "Configure an OAuth client ID and any required secret, without tokenEnv",
        );
      }
      if (
        provider.workspaceId &&
        !provider.slackRest &&
        !provider.redirectUri.startsWith("https:")
      ) {
        throw new Error(
          "Slack MCP requires an HTTPS redirect URI forwarding to the local callback",
        );
      }
      const redirect = new URL(provider.redirectUri);
      if (redirect.pathname !== callbackPath)
        throw new Error(`Redirect URI must end in ${callbackPath}`);
      const state = randomBytes(32).toString("base64url");
      const verifier = randomBytes(48).toString("base64url");
      const url = endpoint(provider.authorize, {
        ...Object.fromEntries(
          Object.entries(provider.params).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        ),
        client_id: provider.clientId,
        redirect_uri: provider.redirectUri,
        response_type: "code",
        state,
        ...(provider.pkce
          ? {
              code_challenge: createHash("sha256")
                .update(verifier)
                .digest("base64url"),
              code_challenge_method: "S256",
            }
          : {}),
      });
      const code = await waitForCode(url, state);
      const next = await exchange(provider, {
        grant_type: "authorization_code",
        code,
        redirect_uri: provider.redirectUri,
        ...(provider.pkce ? { code_verifier: verifier } : {}),
      });
      if (provider.workspaceId) {
        const identity = z
          .object({
            ok: z.literal(true),
            team_id: z.string(),
            user_id: z.string(),
          })
          .parse(
            await json("https://slack.com/api/auth.test", {
              method: "POST",
              headers: bearer(next.access),
            }),
          );
        if (
          identity.team_id !== provider.workspaceId ||
          (name === "slackWork" &&
            identity.user_id !== config.slackWork?.userId)
        ) {
          throw new Error("Slack signed in to a different workspace or user");
        }
      }
      await locked(() => save(file, next));
    },
  };
}

function waitForCode(url: URL, state: string) {
  return new Promise<string>((resolve, reject) => {
    const server = createServer((request, response) => {
      const callback = new URL(request.url ?? "/", loopback);
      if (
        request.method !== "GET" ||
        callback.pathname !== callbackPath ||
        callback.searchParams.get("state") !== state
      ) {
        response.writeHead(400).end("Invalid OAuth callback");
        return;
      }
      const code = callback.searchParams.get("code");
      response
        .writeHead(200, {
          "Content-Type": "text/plain",
          "Cache-Control": "no-store",
          Connection: "close",
        })
        .end(
          code
            ? "Authorization received. Return to the terminal."
            : "Authorization denied.",
        );
      finish(code);
    });
    function finish(code?: string | null, error?: Error) {
      clearTimeout(timeout);
      server.close();
      if (code) resolve(code);
      else reject(error ?? new Error("OAuth authorization denied"));
    }
    const timeout = setTimeout(
      () => finish(null, new Error("OAuth sign-in timed out")),
      5 * 60_000,
    );
    server.once("error", (error) => finish(null, error));
    server.listen(callbackPort, "127.0.0.1", () =>
      console.log(`Open this URL on this computer:\n${url.href}`),
    );
  });
}
