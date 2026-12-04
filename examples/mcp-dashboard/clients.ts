import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export class SourceError extends Error {
  readonly reason: "sign-in" | "access" | "rate-limit" | "unavailable";
  readonly retryAfterMs: number;
  constructor(reason: SourceError["reason"], retryAfterMs = 0) {
    super(reason);
    this.reason = reason;
    this.retryAfterMs = retryAfterMs;
  }
}

export async function checkedFetch(
  url: URL | string,
  options: RequestInit = {},
) {
  const response = await fetch(url, {
    ...options,
    redirect: "error",
    signal: options.signal ?? AbortSignal.timeout(8_000),
  });
  if (response.ok) return response;
  void response.body?.cancel().catch(() => {});
  if (response.status === 401) throw new SourceError("sign-in");
  if (response.status === 403) throw new SourceError("access");
  if (response.status === 429) {
    const seconds = Number(response.headers.get("retry-after"));
    throw new SourceError(
      "rate-limit",
      Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 60_000,
    );
  }
  throw new SourceError("unavailable");
}

export async function json(
  url: URL | string,
  options?: RequestInit,
): Promise<unknown> {
  return (await checkedFetch(url, options)).json();
}

export type ReadTool = (
  name: string,
  args: Record<string, unknown>,
) => Promise<unknown>;

export async function withMcp<T>(
  endpoint: string,
  token: string,
  read: (call: ReadTool) => Promise<T>,
): Promise<T> {
  const deadline = AbortSignal.timeout(16_000);
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    fetch: (url, init) =>
      fetch(url, {
        ...init,
        redirect: "error",
        signal: init?.signal
          ? AbortSignal.any([deadline, init.signal])
          : deadline,
      }).then((response) => {
        if ([401, 403, 429].includes(response.status)) {
          void response.body?.cancel().catch(() => {});
          if (response.status === 401) throw new SourceError("sign-in");
          if (response.status === 403) throw new SourceError("access");
          throw new SourceError(
            "rate-limit",
            (Number(response.headers.get("retry-after")) || 60) * 1000,
          );
        }
        return response;
      }),
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: "goose-dashboard", version: "1.0.0" });
  try {
    await client.connect(transport, { signal: deadline });
    return await read(async (name, args) => {
      const result = await client.callTool(
        { name, arguments: args },
        undefined,
        { signal: deadline },
      );
      if (result.isError) throw new SourceError("unavailable");
      if (result.structuredContent !== undefined)
        return result.structuredContent;
      // Some upstream servers send their JSON in a text content block.
      if (Array.isArray(result.content)) {
        for (const entry of result.content) {
          if (entry.type === "text" && typeof entry.text === "string") {
            try {
              return JSON.parse(entry.text);
            } catch {
              continue;
            }
          }
        }
      }
      throw new SourceError("unavailable");
    });
  } finally {
    if (transport.sessionId && !deadline.aborted) {
      await transport.terminateSession().catch(() => undefined);
    }
    await client.close();
  }
}

export function bearer(token: string) {
  return { Authorization: `Bearer ${token}` };
}

export function endpoint(base: string, params: Record<string, string>) {
  const url = new URL(base);
  for (const [key, value] of Object.entries(params))
    url.searchParams.set(key, value);
  return url;
}
