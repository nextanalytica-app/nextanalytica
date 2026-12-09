/**
 * A read-only git repository made in memory from a set of files, served over git's "dumb" HTTP protocol (BACKLOG E9.5):
 * `info/refs`, `HEAD` and loose objects. Any git client clones and fetches it; nothing is stored on disk. The commit is
 * built on top of the last one only when the files changed, so a fetch with nothing new downloads nothing and a pull
 * always moves forward.
 */
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";

export interface Repo { head: string; objects: Map<string, Buffer> }

const sha1 = (b: Buffer) => createHash("sha1").update(b).digest("hex");

function object(objects: Map<string, Buffer>, type: "blob" | "tree" | "commit", body: Buffer): string {
  const raw = Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]);
  const id = sha1(raw);
  objects.set(id, deflateSync(raw));
  return id;
}

type Dir = Map<string, string | Dir>; // a file's content, or a directory

/** Git sorts tree entries by name, a directory as if its name ended with "/". */
function tree(objects: Map<string, Buffer>, dir: Dir): string {
  const entries = [...dir.entries()].map(([name, v]) => ({ name, dir: typeof v !== "string", id: typeof v === "string" ? object(objects, "blob", Buffer.from(v, "utf8")) : tree(objects, v) }))
    .sort((a, b) => Buffer.compare(Buffer.from(a.name + (a.dir ? "/" : "")), Buffer.from(b.name + (b.dir ? "/" : ""))));
  return object(objects, "tree", Buffer.concat(entries.map(e => Buffer.concat([Buffer.from(`${e.dir ? "40000" : "100644"} ${e.name}\0`), Buffer.from(e.id, "hex")]))));
}

/** The tree of these files (path → text), with every object it needs. */
export function buildTree(files: Record<string, string>): { tree: string; objects: Map<string, Buffer> } {
  const root: Dir = new Map();
  for (const [path, content] of Object.entries(files)) {
    const parts = path.split("/").filter(Boolean);
    let d = root;
    for (const p of parts.slice(0, -1)) { let n = d.get(p); if (typeof n !== "object") d.set(p, n = new Map()); d = n as Dir; }
    d.set(parts.at(-1)!, content);
  }
  const objects = new Map<string, Buffer>();
  return { tree: tree(objects, root), objects };
}

/** A commit of a tree on top of `parent` (none for the first), at `time` (seconds). */
export function commit(tree: string, parent: string | null, time: number, message = "nextanalytica skills"): { sha: string; data: Buffer } {
  const objects = new Map<string, Buffer>();
  const who = `nextanalytica <hello@nextanalytica.app> ${Math.floor(time)} +0000`;
  const sha = object(objects, "commit", Buffer.from(`tree ${tree}\n${parent ? `parent ${parent}\n` : ""}author ${who}\ncommitter ${who}\n\n${message}\n`));
  return { sha, data: objects.get(sha)! };
}

/** A whole repository in memory, one commit (tests, and anything without history). */
export function buildRepo(files: Record<string, string>): Repo {
  const t = buildTree(files), c = commit(t.tree, null, 1767225600);
  t.objects.set(c.sha, c.data);
  return { head: c.sha, objects: t.objects };
}

/** Answers one dumb-protocol request: the refs, HEAD, or an object found by `object`. */
export async function serveWith(head: string, path: string, object: (sha: string) => Promise<Buffer | undefined>): Promise<{ type: string; body: Buffer | string } | null> {
  if (path === "info/refs") return { type: "text/plain", body: `${head}\trefs/heads/main\n` };
  if (path === "HEAD") return { type: "text/plain", body: "ref: refs/heads/main\n" };
  if (path === "objects/info/packs") return { type: "text/plain", body: "" };
  const m = /^objects\/([0-9a-f]{2})\/([0-9a-f]{38})$/.exec(path);
  const o = m ? await object(m[1]! + m[2]!) : undefined;
  return o ? { type: "application/x-git-loose-object", body: o } : null;
}

/** The same, for a repository in memory. */
export const serve = (repo: Repo, path: string) => serveWith(repo.head, path, async sha => repo.objects.get(sha));
