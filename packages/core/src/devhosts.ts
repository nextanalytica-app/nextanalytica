/**
 * Development hosts: addresses of a person's own machine, a cloud editor or a tunnel. Events from them are noted
 * during setup, never stored, and none of them is a project's domain. A port (`localhost:3000`) is ignored. `.local` is an
 * mDNS name on the local network (the Local app for WordPress serves sites there), never a public address.
 */
const SUFFIXES = [".localhost", ".local", ".test", ".app.github.dev", ".stackblitz.io", ".webcontainer.io", ".gitpod.io", ".ngrok-free.app", ".ngrok.io", ".ngrok.app"];

export function isDevHost(host: string): boolean {
  let h = host.trim().toLowerCase().replace(/\.$/, "");
  h = h.replace(/:\d*$/, "");
  // the sender chooses the host: only a plain hostname (or exactly [::1]) can be a development host
  if (h !== "[::1]" && !/^[a-z0-9.-]+$/.test(h)) return false;
  if (h === "localhost" || h === "127.0.0.1" || h === "[::1]") return true;
  if (SUFFIXES.some(s => h.endsWith(s))) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}
