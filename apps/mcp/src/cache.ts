/**
 * A short cache for agents' repeated reads (BACKLOG E4.7): an agent often asks the same thing twice in a conversation
 * (a dashboard, then the same query again to quote it). The answer is kept a minute per project and arguments, never
 * across projects; anything an agent writes on a project clears that project's answers. Access is checked before a
 * cached answer is handed out (the tool's `run` does that first), so a cache hit never skips a role check.
 */
export class ReadCache {
  private readonly m = new Map<string, { at: number; value: unknown }>();
  constructor(readonly ttlMs = 60_000, readonly max = 300, private readonly now = () => Date.now()) {}

  private key(projectId: string, tool: string, args: unknown) { return `${projectId}|${tool}|${JSON.stringify(args)}`; }

  async get<T>(projectId: string, tool: string, args: unknown, fn: () => Promise<T>): Promise<T> {
    const k = this.key(projectId, tool, args), hit = this.m.get(k);
    if (hit && this.now() - hit.at < this.ttlMs) { this.m.delete(k); this.m.set(k, hit); return hit.value as T; }
    const value = await fn();
    this.m.set(k, { at: this.now(), value });
    while (this.m.size > this.max) this.m.delete(this.m.keys().next().value!);
    return value;
  }

  /** After a write on the project: its answers are read fresh. */
  clear(projectId: string) { for (const k of this.m.keys()) if (k.startsWith(`${projectId}|`)) this.m.delete(k); }
  get size() { return this.m.size; }
}
