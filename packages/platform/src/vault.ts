import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname } from "node:path";

/**
 * The vault: the only place a project's keys and tokens live. A secret goes in by reference and comes
 * out only to the tool gateway at the moment of a call; it never reaches a model, the client or a log. A reference
 * looks like `vault:<project>/<name>`, which is all anything else ever holds.
 */
export type SecretRef = `vault:${string}`;

export interface Vault {
  put(projectId: string, name: string, value: string): Promise<SecretRef>;
  /** Only the tool gateway calls this. */
  reveal(ref: SecretRef): Promise<string>;
  remove(ref: SecretRef): Promise<void>;
  has(ref: SecretRef): Promise<boolean>;
  /** Every secret of one project, gone (a project deleted). */
  forget(projectId: string): Promise<void>;
}

export const refFor = (projectId: string, name: string): SecretRef => `vault:${projectId}/${name}`;

export const assertRef = (ref: string) => {
  if (!/^vault:[a-z0-9-]+\/[a-z0-9._-]+$/i.test(ref)) throw new Error("Not a vault reference");
};

/** In memory, for tests and the demo. */
export class MemoryVault implements Vault {
  private data = new Map<string, string>();
  async put(projectId: string, name: string, value: string) { const r = refFor(projectId, name); assertRef(r); this.data.set(r, value); return r; }
  async reveal(ref: SecretRef) { assertRef(ref); const v = this.data.get(ref); if (v === undefined) throw new Error(`No secret at ${ref}`); return v; }
  async remove(ref: SecretRef) { this.data.delete(ref); }
  async has(ref: SecretRef) { return this.data.has(ref); }
  async forget(projectId: string) { for (const k of [...this.data.keys()]) if (k.startsWith(`vault:${projectId}/`)) this.data.delete(k); }
}

/**
 * A file vault for local development: AES-256-GCM, its key derived from VAULT_PASSPHRASE. In production the vault is a
 * cloud KMS; this one exists so dev never writes a key in plain text.
 */
export class FileVault implements Vault {
  private key: Buffer;
  constructor(private path: string, passphrase: string) {
    if (!passphrase || passphrase.length < 12) throw new Error("VAULT_PASSPHRASE must be at least 12 characters");
    this.key = scryptSync(passphrase, "nextanalytica-vault", 32);
  }
  private read(): Record<string, string> { return existsSync(this.path) ? JSON.parse(readFileSync(this.path, "utf8")) : {}; }
  private write(d: Record<string, string>) { mkdirSync(dirname(this.path), { recursive: true }); writeFileSync(this.path, JSON.stringify(d), { mode: 0o600 }); }
  async put(projectId: string, name: string, value: string) {
    const r = refFor(projectId, name); assertRef(r);
    const iv = randomBytes(12); const c = createCipheriv("aes-256-gcm", this.key, iv);
    const enc = Buffer.concat([c.update(value, "utf8"), c.final()]);
    const d = this.read(); d[r] = [iv, c.getAuthTag(), enc].map((b) => b.toString("base64")).join("."); this.write(d);
    return r;
  }
  async reveal(ref: SecretRef) {
    assertRef(ref); const v = this.read()[ref]; if (!v) throw new Error(`No secret at ${ref}`);
    const [iv, tag, enc] = v.split(".").map((s) => Buffer.from(s, "base64"));
    const d = createDecipheriv("aes-256-gcm", this.key, iv!); d.setAuthTag(tag!);
    return Buffer.concat([d.update(enc!), d.final()]).toString("utf8");
  }
  async remove(ref: SecretRef) { const d = this.read(); delete d[ref]; this.write(d); }
  async has(ref: SecretRef) { return ref in this.read(); }
  async forget(projectId: string) { const d = this.read(); for (const k of Object.keys(d)) if (k.startsWith(`vault:${projectId}/`)) delete d[k]; this.write(d); }
}

/**
 * Seals and opens a secret with AES-256-GCM under a 32-byte master key, binding it to its reference (as additional
 * authenticated data), so a ciphertext copied under another project's reference won't open. Used by the database vault.
 */
export function seal(masterKey: Buffer, ref: string, value: string) {
  const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", masterKey, iv);
  c.setAAD(Buffer.from(ref));
  const enc = Buffer.concat([c.update(value, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString("base64")).join(".");
}
export function open(masterKey: Buffer, ref: string, sealed: string) {
  const [iv, tag, enc] = sealed.split(".").map((x) => Buffer.from(x, "base64"));
  const d = createDecipheriv("aes-256-gcm", masterKey, iv!);
  d.setAAD(Buffer.from(ref)); d.setAuthTag(tag!);
  return Buffer.concat([d.update(enc!), d.final()]).toString("utf8");
}
export function masterKeyFrom(b64: string) {
  const k = Buffer.from(b64, "base64");
  if (k.length !== 32) throw new Error("VAULT_MASTER_KEY must be 32 bytes, base64 (openssl rand -base64 32)");
  return k;
}

/** Drops anything that looks like a secret from text before it is logged or shown to a model (defence in depth). */
export function redact(text: string): string {
  return text
    .replace(/\b(sk|pk|rk|xox[abp]|ghp|gho|github_pat|AKIA)[-_A-Za-z0-9]{8,}/g, "[redacted]")
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/-]{12,}=*/g, "$1 [redacted]")
    .replace(/(password|secret|token|api[_-]?key)(["':=\s]+)[^\s"',}]{6,}/gi, "$1$2[redacted]");
}
