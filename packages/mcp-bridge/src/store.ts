/**
 * The browser sign-in, kept on this computer: the registered client, the tokens and the loopback port, for one server
 * address. Mode 0600 in a 0700 folder (modes don't apply on Windows, so a failed chmod is ignored). Written to a temp
 * file and renamed, so a reader never sees half a file. An agent key is never written here.
 */
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";

export type Saved = {
  server: string;
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens & { obtained_at: number };
  verifier?: string;
  port?: number;
};

const quietly = (f: () => void) => { try { f(); } catch { /* Windows has no POSIX modes */ } };

export class TokenStore {
  constructor(readonly file: string, private server: URL) {}

  read(): Saved {
    const none: Saved = { server: this.server.href };
    let raw: string;
    try { raw = readFileSync(this.file, "utf8"); } catch { return none; }
    try {
      const s = JSON.parse(raw) as Saved;
      return s && typeof s === "object" && s.server === this.server.href ? s : none;
    } catch { return none; }
  }

  write(s: Saved): void {
    const dir = dirname(this.file);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    quietly(() => chmodSync(dir, 0o700));
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ ...s, server: this.server.href }, null, 2) + "\n", { mode: 0o600 });
    quietly(() => chmodSync(tmp, 0o600));
    renameSync(tmp, this.file);
  }

  clear(): void { rmSync(this.file, { force: true }); }
}
