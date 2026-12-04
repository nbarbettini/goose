import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";

const credential = z.object({
  clientId: z.string().min(1).optional(),
  clientSecret: z.string().min(1).optional(),
  redirectUri: z
    .url()
    .refine((value) => {
      const url = new URL(value);
      return (
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash &&
        (url.protocol === "https:" ||
          (url.protocol === "http:" &&
            ["localhost", "127.0.0.1"].includes(url.hostname)))
      );
    })
    .optional(),
  tokenEnv: z
    .string()
    .regex(/^[A-Za-z_][A-Za-z_0-9]*$/)
    .optional(),
});
const mode = z.enum(["mcp", "api"]).default("mcp");
const slack = credential.extend({
  mode,
  workspaceId: z.string().regex(/^[TE][A-Z0-9]+$/),
  workspaceUrl: z.string().regex(/^https:\/\/[a-z0-9-]+\.slack\.com\/?$/),
  scopes: z
    .array(z.string().regex(/^[a-z_]+:(read([.][a-z]+)?|history)$/))
    .optional(),
});
const slackChannel = z.string().regex(/^[CGD][A-Z0-9]+$/);

export const accountNames = [
  "google",
  "linear",
  "github",
  "slackPersonal",
  "slackWork",
] as const;
export type AccountName = (typeof accountNames)[number];
const configSchema = z
  .object({
    timeZone: z
      .string()
      .refine((zone) => {
        try {
          new Intl.DateTimeFormat("en", { timeZone: zone });
          return true;
        } catch {
          return false;
        }
      })
      .default(Intl.DateTimeFormat().resolvedOptions().timeZone),
    google: credential
      .extend({
        mode,
        calendars: z
          .array(z.string().min(1))
          .min(1)
          .max(5)
          .default(["primary"]),
        days: z.number().int().min(1).max(30).default(7),
      })
      .optional(),
    linear: credential
      .extend({
        unreadOnly: z.boolean().default(false),
        tokenKind: z.enum(["api-key", "oauth"]).default("api-key"),
      })
      .optional(),
    github: credential
      .extend({
        mode,
        login: z.string().regex(/^[a-zA-Z0-9-]+$/),
        organization: z
          .string()
          .regex(/^[a-zA-Z0-9-]+$/)
          .optional(),
        includeTeamRequests: z.boolean().default(false),
        oauthRepoScope: z.boolean().default(false),
      })
      .optional(),
    slackPersonal: slack.extend({ channelId: slackChannel }).optional(),
    slackWork: slack
      .extend({
        userId: z.string().regex(/^[UW][A-Z0-9]+$/),
        trackedThreads: z
          .array(
            z.object({
              channelId: slackChannel,
              timestamp: z.string().regex(/^\d+\.\d+$/),
            }),
          )
          .max(10)
          .default([]),
      })
      .optional(),
  })
  .strict();

export type LiveConfig = z.infer<typeof configSchema>;

export async function loadConfig(path: string) {
  return configSchema.parse(JSON.parse(await readFile(path, "utf8")));
}

export function configPath(args: string[]) {
  const index = args.indexOf("--config");
  if (index === -1) return undefined;
  const path = args[index + 1];
  if (!path) throw new Error("--config requires a file path");
  return resolve(path);
}
