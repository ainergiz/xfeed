#!/usr/bin/env bun
import type { ReactNode } from "react";

import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { cac } from "cac";

import type { BrowserId } from "@/config/types";

import { getPublicPosts } from "@/api/public-page";
import { App } from "@/app";
import { detectAvailableBrowsers, isInteractive } from "@/auth/browser-detect";
import { promptBrowserSelection } from "@/auth/browser-picker";
import { checkAuth, formatWarnings } from "@/auth/check";
import { promptManualTokenEntry } from "@/auth/manual-entry";
import {
  clearBrowserPreference,
  getConfigPath,
  loadConfig,
  updateConfig,
} from "@/config/loader";
import { getPreferencesPath, loadPreferences } from "@/config/preferences";
import { FeedProvider } from "@/contexts/FeedProvider";
import { PreviewScreen } from "@/screens/PreviewScreen";

import { version } from "../package.json";

/**
 * Check if running in Apple Terminal which has limited color support
 * Blocks execution since the UI is unusable without true color
 */
function checkTerminalCompatibility(): void {
  const termProgram = process.env.TERM_PROGRAM;
  const colorterm = process.env.COLORTERM;

  // Apple Terminal doesn't set COLORTERM and has limited true color support
  if (termProgram === "Apple_Terminal" && colorterm !== "truecolor") {
    console.error(
      "\x1b[31m✗ Apple Terminal is not supported.\x1b[0m\n\n" +
        "  xfeed requires a terminal with true color (24-bit) support.\n" +
        "  Apple Terminal only supports 256 colors, causing display issues.\n\n" +
        "  \x1b[1mRecommended terminals:\x1b[0m\n" +
        "    • Ghostty  - https://ghostty.org\n" +
        "    • iTerm2   - https://iterm2.com\n" +
        "    • Kitty    - https://sw.kovidgoyal.net/kitty\n" +
        "    • Warp     - https://warp.dev\n"
    );
    process.exit(1);
  }
}

async function launch(content: ReactNode, images?: boolean) {
  // Load user preferences
  const { preferences, warnings: prefWarnings } = loadPreferences();

  if (images === false) preferences.media.inline = false;

  // Show preference warnings if any
  if (prefWarnings.length > 0) {
    console.warn("Preference warnings:");
    for (const warning of prefWarnings) {
      console.warn(`  - ${warning}`);
    }
    console.warn(`  Config file: ${getPreferencesPath()}\n`);
  }

  // Clear screen before launching TUI (removes any auth flow output)
  process.stdout.write("\x1b[2J\x1b[H");

  // Launch TUI
  const renderer = await createCliRenderer({
    exitOnCtrlC: true,
  });

  createRoot(renderer).render(
    <FeedProvider preferences={preferences}>{content}</FeedProvider>
  );
}

type Login = {
  cookieSource?: BrowserId;
  authToken?: string;
  ct0?: string;
};

async function chooseLogin(): Promise<Login> {
  const browsers = detectAvailableBrowsers();
  if (!isInteractive()) {
    const browser = browsers[0];
    if (!browser) {
      console.error(
        "No signed-in browser found. To view a public post, use xfeed --preview <url>."
      );
      process.exit(1);
    }
    console.log(`Auto-selecting ${browser.name} (non-interactive mode).`);
    return { cookieSource: browser.id };
  }

  const choice = await promptBrowserSelection(browsers);
  if (!choice.ok) {
    if (choice.reason === "cancelled") {
      console.log("\nCancelled.");
      process.exit(0);
    }
    console.error(
      "No browsers available. To view a public post, use xfeed --preview <url>."
    );
    process.exit(1);
  }
  if ("browser" in choice) return { cookieSource: choice.browser };
  const manual = await promptManualTokenEntry();
  if (!manual.ok) process.exit(0);
  return manual.tokens;
}

const cli = cac("xfeed");

const VALID_BROWSERS: BrowserId[] = [
  "safari",
  "chrome",
  "brave",
  "arc",
  "firefox",
];

cli
  .command("", "Launch xfeed TUI")
  .usage("[--preview <url>] [--no-images] [options]")
  .example("  xfeed --preview https://x.com/NASAEarth")
  .example(
    "  xfeed --preview https://x.com/NASAEarth/status/2130437266988269906"
  )
  .example("  xfeed --no-images")
  .option("--auth-token <token>", "X auth_token cookie")
  .option("--ct0 <token>", "X ct0 cookie (CSRF token)")
  .option(
    "--browser <browser>",
    "Browser to read cookies from (safari, chrome, brave, arc, firefox)"
  )
  .option("--chrome-profile <profile>", "Chrome/Brave/Arc profile name")
  .option("--firefox-profile <profile>", "Firefox profile name")
  .option(
    "--preview <url>",
    "Read a public X post or profile without signing in"
  )
  .option("--no-images", "Load images only when you open them")
  .option("--skip-validation", "Skip API validation of credentials")
  .option("--reset-auth", "Clear saved login information and re-prompt")
  .action(
    async (options: {
      authToken?: string;
      ct0?: string;
      browser?: string;
      chromeProfile?: string;
      firefoxProfile?: string;
      preview?: string;
      images?: boolean;
      skipValidation?: boolean;
      resetAuth?: boolean;
    }) => {
      // Check terminal compatibility first
      checkTerminalCompatibility();

      // Public previews never read, clear, or validate saved credentials.
      if (options.preview !== undefined) {
        if (typeof options.preview !== "string") {
          console.error("Use --preview with a single post or profile URL.");
          process.exit(1);
        }
        const preview = await getPublicPosts(options.preview);
        if (!preview.ok) {
          console.error(preview.error);
          process.exit(1);
        }
        return launch(<PreviewScreen posts={preview.value} />, options.images);
      }

      // Handle --reset-auth
      if (options.resetAuth) {
        clearBrowserPreference();
        console.log(`Cleared saved auth from ${getConfigPath()}\n`);
      }

      // Validate browser option if provided via CLI
      if (
        options.browser &&
        !VALID_BROWSERS.includes(options.browser as BrowserId)
      ) {
        console.error(
          `Invalid browser: ${
            options.browser
          }. Must be one of: ${VALID_BROWSERS.join(", ")}`
        );
        process.exit(1);
      }

      const config = loadConfig();
      const chromeProfile = options.chromeProfile ?? config.chromeProfile;
      const firefoxProfile = options.firefoxProfile ?? config.firefoxProfile;
      const supplied = !!(options.authToken || options.ct0);
      const explicitBrowser = options.browser as BrowserId | undefined;
      let login: Login;
      let remember = false;

      if (supplied) {
        login = {
          authToken: options.authToken,
          ct0: options.ct0,
          cookieSource: explicitBrowser,
        };
      } else if (!explicitBrowser && config.authToken && config.ct0) {
        login = { authToken: config.authToken, ct0: config.ct0 };
      } else {
        const browser = explicitBrowser ?? config.browser;
        login = browser ? { cookieSource: browser } : await chooseLogin();
        remember = true;
      }

      const validate = (source: Login) =>
        checkAuth({
          ...source,
          chromeProfile,
          firefoxProfile,
          skipValidation: options.skipValidation,
        });
      let authResult = await validate(login);
      if (
        !authResult.ok &&
        isInteractive() &&
        (authResult.errorType === "missing_credentials" ||
          authResult.errorType === "expired_session")
      ) {
        console.error(authResult.error);
        console.log("\nLet's re-authenticate.\n");
        login = await chooseLogin();
        remember = true;
        authResult = await validate(login);
      }

      if (!authResult.ok) {
        console.error(authResult.error);
        if (authResult.warnings.length > 0) {
          console.error("\nDetails:\n" + formatWarnings(authResult.warnings));
        }
        process.exit(1);
      }
      if (authResult.warnings.length) {
        console.warn("Warnings:\n" + formatWarnings(authResult.warnings));
      }

      // A failed request, cancellation or unvalidated session must never
      // overwrite a working login. Command-line credentials are transient.
      if (remember && !options.skipValidation) {
        const { authToken, ct0 } = authResult.cookies;
        if (authToken && ct0) {
          updateConfig({
            browser: login.cookieSource,
            authToken,
            ct0,
            chromeProfile,
            firefoxProfile,
          });
        }
      }

      await launch(
        <App client={authResult.client} user={authResult.user} />,
        options.images
      );
    }
  );

cli.help((sections) =>
  sections
    .filter(
      ({ title }) => title !== "Commands" && !title?.startsWith("For more info")
    )
    .map(({ title, body }) => ({
      title,
      // cac displays the positive default for a negated option.
      body: body.replace(" (default: true)", ""),
    }))
);
cli.version(version);
try {
  cli.parse(process.argv, { run: false });
  await cli.runMatchedCommand();
} catch (error) {
  console.error(
    `xfeed: ${error instanceof Error ? error.message : String(error)}`
  );
  process.exitCode = 1;
}
