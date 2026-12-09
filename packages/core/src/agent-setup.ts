/**
 * The setup playbook: what a coding agent does to set nextanalytica up for its person, in order. One source for the
 * MCP server's instructions while a person sets up, `/setup.md` and the onboarding messages.
 */

export interface SetupStep {
  key: "connect" | "project" | "tag" | "people" | "server" | "check" | "build" | "release" | "domain" | "app" | "crawlers";
  title: string;
  text: string;
}

/** What the wizard (`@nextanalytica/wizard`) changes: until it is on npm (TAG_WIZARD_PUBLISHED), no step names it. */
/** `mobile: false` drops the mobile app step: a self-host's agent isn't handed the React Native SDK (our host is built into it). */
export interface SetupOptions { wizard: boolean; mobile?: boolean }

export function setupSteps(o: SetupOptions): readonly SetupStep[] {
  return allSteps(o).filter(s => s.key !== "app" || o.mobile !== false);
}

function allSteps(o: SetupOptions): readonly SetupStep[] {
  return [
    { key: "connect", title: "Connect", text: "Add the remote MCP server and name it nextanalytica; the person signs in once in the browser." },
    { key: "project", title: "Create the project", text: "Call create_project with the app's name. No domain yet is fine." },
    { key: "tag", title: "Add the tag", text: o.wizard
      ? "Call get_tag. For a JavaScript app run its wizard command; otherwise add the script line to the layout."
      : "Call get_tag and add its script line (or its npm package, where it offers one) to the app's shared layout, as it says for the framework." },
    { key: "people", title: "Know the people", text: "Call identify after sign-in and reset on sign-out; call consent where the app has a cookie banner. The tag stays cookieless until consent." },
    { key: "server", title: "Add a server key", text: "If the app has a server, call make_server_key, put the key in an env variable, never in a committed file, and check the env file is git-ignored; send orders and signups from the server." },
    { key: "check", title: "Check it", text: o.wizard
      ? "Call check_setup. Open the local page in a browser if you can, or run the wizard's check command."
      : "Call check_setup. Open the local page in a browser if you can, or ask the person to open it once." },
    { key: "build", title: "Look while you build", text: "While you build, open the app's pages in a browser and call dev_report: it lists the errors, failed requests and slow loads the browser saw on a development host such as localhost. Fix them, reload and call it again." },
    { key: "release", title: "Set the release", text: "Set the tag's release to the build's commit (data-release on the line, the release prop of the npm components, from the host's commit variable); where the app can't, call mark_release after each deploy. After each deploy, call check_release." },
    { key: "app", title: "Add a mobile app", text: "For a React Native or Expo app, call add_app with the iOS bundle identifier and the Android application id (once per platform), then add the SDK as get_tag's app section says. Development builds show in check_setup and dev_report; the first release build verifies the app." },
    { key: "domain", title: "Add the domain", text: "When the app is deployed, call add_domain with its address; ask the person before adding a preview address." },
    { key: "crawlers", title: "See AI crawlers", text: "AI crawlers never run the tag: only the site's server or CDN sees them. Find where the site is served from (Cloudflare in front of it, Next.js middleware or WordPress) and add the AI crawler sender as get_tag's crawlers section says, with the server key in an env variable or a secret, one sender per site. If none fits, tell the person AI crawlers aren't counted yet." },
  ];
}

/** The steps the static pages (setup.md, the onboarding messages) show: the wizard is on npm since 2026-11-30. */
export const SETUP_STEPS: readonly SetupStep[] = setupSteps({ wizard: true });

/** The steps as markdown lines, numbered; the first names the server's address, the second where projects live. */
export function setupMarkdown(mcpUrl: string, appUrl: string, o: SetupOptions): string[] {
  const extra: Partial<Record<SetupStep["key"], string>> = {
    connect: ` The address is ${mcpUrl}.`,
    project: ` Projects are also listed at ${appUrl}.`,
  };
  return setupSteps(o).map((s, i) => `${i + 1}. **${s.title}.** ${s.text}${extra[s.key] ?? ""}`);
}

/** What the MCP server tells an agent while its person is setting up. */
export function setupInstructions(mcpUrl: string, o: SetupOptions): string {
  return [
    `nextanalytica is web analytics your agent reads over MCP (${mcpUrl}). The person is setting it up now: do the steps yourself, in order, and tell them in a line what you did.`,
    ...setupSteps(o).slice(1).map((s, i) => `${i + 1}. **${s.title}.** ${s.text}`),
    "Ask before you commit or deploy. Never write a tag from memory, and never ask for a password.",
  ].join("\n");
}
