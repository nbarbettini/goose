import {
  accountNames,
  configPath,
  loadConfig,
  type AccountName,
} from "./config.ts";
import { authFor } from "./oauth.ts";

const [name, ...args] = process.argv.slice(2);
const path = configPath(args);
if (!path || !accountNames.includes(name as AccountName)) {
  console.error(
    "Usage: npm run sign-in -- <google|linear|github|slackPersonal|slackWork> --config <file>",
  );
  process.exitCode = 1;
} else {
  try {
    await authFor(await loadConfig(path), path, name as AccountName).signIn();
    console.log("Signed in. The dashboard can now read this source.");
  } catch (error) {
    console.error(
      "Sign-in failed. Check the configured client, scopes, redirect URL, and account.",
    );
    if (
      error instanceof Error &&
      /^(Configure an OAuth|Slack MCP requires|Redirect URI must|OAuth sign-in timed out|Slack signed in)/.test(
        error.message,
      )
    ) {
      console.error(error.message);
    }
    process.exitCode = 1;
  }
}
