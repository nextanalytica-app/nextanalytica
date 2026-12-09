/** Opens the sign-in page in the person's browser, after saying so on stderr with the link (in case it can't open). */
import { spawn } from "node:child_process";

/**
 * The command that opens `url`. On Windows not `cmd /c start`: cmd splits the address at its first `&`, so the
 * sign-in page would open without most of its parameters.
 */
export function browserCommand(platform: NodeJS.Platform, url: URL): [string, string[]] {
  if (platform === "win32") return ["rundll32", ["url.dll,FileProtocolHandler", url.href]];
  return [platform === "darwin" ? "open" : "xdg-open", [url.href]];
}

export function openBrowser(url: URL, say: (line: string) => void): void {
  say(`Sign in to nextanalytica in your browser: ${url.href}`);
  const [cmd, args] = browserCommand(process.platform, url);
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => {}); // no browser here: the link above is enough
    child.unref();
  } catch { /* the link above is enough */ }
}
