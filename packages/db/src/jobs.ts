/**
 * The region's job queue and scheduler (BACKLOG E2.7, DATA-ARCHITECTURE §4 Scheduler), on the region's own Postgres.
 *
 * - `enqueue` adds a job; with `dedupe`, only one open job of that kind and key exists at a time.
 * - `claim` takes due jobs with `FOR UPDATE SKIP LOCKED`, so any number of workers share the queue; a taken job is
 *   leased, and a worker that dies lets it go when the lease runs out. A job whose worker died on its last attempt is
 *   marked dead instead of taken again, so a job that brings the worker down can't do it forever.
 * - `fail` puts a job back with a growing wait (30 s, 1 min, 2 min, … at most an hour), and after its last attempt
 *   marks it dead: kept, with its error, for someone to look at.
 * - `lead` is the scheduler's leader lease: of all workers in a region, one queues the scheduled jobs.
 * - `due` queues each scheduled job whose interval has passed, once, even across a change of leader.
 */
import { uuidv7 } from "./ids.ts";
import type pg from "pg";
import { scrubText } from "@nextanalytica/platform/logger";
import { captureError } from "@nextanalytica/platform/errors";

export interface Job { id: string; kind: string; payload: Record<string, unknown>; attempts: number; max_attempts: number }
export interface Schedule { name: string; kind: string; everyMs: number; payload?: Record<string, unknown> }

const MINUTE = 60_000;
/** The wait before attempt n+1 after n failed: 30 s doubling, at most an hour. */
export const backoffMs = (attempts: number) => Math.min(60 * MINUTE, 30_000 * 2 ** Math.max(0, attempts - 1));

export class JobQueue {
  constructor(readonly db: pg.Pool, readonly o: { leaseMs?: number } = {}) {}
  private get lease() { return this.o.leaseMs ?? 5 * MINUTE; }
  get leaseMs() { return this.lease; }

  /** Queues a job; with `dedupe`, a second open one of the same kind and key is not added (returns null). */
  async enqueue(kind: string, payload: Record<string, unknown> = {}, o: { dedupe?: string; runAt?: Date; maxAttempts?: number } = {}): Promise<string | null> {
    const id = uuidv7();
    const r = await this.db.query(
      `INSERT INTO job (id, kind, payload, dedupe, run_at, max_attempts) VALUES ($1, $2, $3, $4, coalesce($5, now()), $6)
       ON CONFLICT (kind, dedupe) WHERE dedupe IS NOT NULL AND done_at IS NULL AND dead_at IS NULL DO NOTHING`,
      [id, kind, JSON.stringify(payload), o.dedupe ?? null, o.runAt ?? null, o.maxAttempts ?? 5]);
    return r.rowCount ? id : null;
  }

  /** Takes up to `n` due jobs for this worker, leased for `leaseMs`; those whose last attempt never ended are marked dead. */
  async claim(worker: string, n = 5, kinds?: string[]): Promise<Job[]> {
    // fail() marks a job dead after its last attempt, but never runs when the attempt took the process down with it
    await this.db.query(
      `UPDATE job SET dead_at = now(), locked_by = NULL, locked_until = NULL, last_error = 'The worker stopped during its last attempt'
       WHERE id IN (SELECT id FROM job WHERE done_at IS NULL AND dead_at IS NULL AND attempts >= max_attempts
                      AND (locked_until IS NULL OR locked_until < now()) AND ($1::text[] IS NULL OR kind = ANY($1))
                    FOR UPDATE SKIP LOCKED)`, [kinds ?? null]);
    const r = await this.db.query<Job>(
      `UPDATE job SET locked_by = $1, locked_until = now() + ($2 || ' milliseconds')::interval, attempts = attempts + 1,
              started_at = coalesce(started_at, now())
       WHERE id IN (SELECT id FROM job WHERE done_at IS NULL AND dead_at IS NULL AND run_at <= now() AND attempts < max_attempts
                      AND (locked_until IS NULL OR locked_until < now()) AND ($4::text[] IS NULL OR kind = ANY($4))
                    ORDER BY run_at FOR UPDATE SKIP LOCKED LIMIT $3)
       RETURNING id, kind, payload, attempts, max_attempts`, [worker, String(this.lease), n, kinds ?? null]);
    return r.rows;
  }

  /**
   * An attempt is its job's `id`, its `attempts` count and the worker holding it: complete, fail and renew write only
   * while the caller's attempt is still the one that holds an open job, and say whether it was.
   */
  async complete(job: Pick<Job, "id" | "attempts">, worker: string): Promise<boolean> {
    const r = await this.db.query(
      `UPDATE job SET done_at = now(), locked_by = NULL, locked_until = NULL, last_error = NULL
       WHERE id = $1 AND attempts = $2 AND locked_by = $3 AND done_at IS NULL AND dead_at IS NULL`, [job.id, job.attempts, worker]);
    return !!r.rowCount;
  }

  /** A failed attempt: back to the queue after a wait, or dead after the last attempt. Returns which, or "lost" when the attempt no longer holds the job. */
  async fail(job: Pick<Job, "id" | "attempts" | "max_attempts">, worker: string, error: unknown): Promise<"retry" | "dead" | "lost"> {
    const msg = scrubText(error instanceof Error ? error.message : String(error)).slice(0, 2000); // kept for people to read: no secrets
    const dead = job.attempts >= job.max_attempts;
    const r = await this.db.query(
      `UPDATE job SET locked_by = NULL, locked_until = NULL, last_error = $2,
              run_at = CASE WHEN $3 THEN run_at ELSE now() + ($4 || ' milliseconds')::interval END,
              dead_at = CASE WHEN $3 THEN now() END
       WHERE id = $1 AND attempts = $5 AND locked_by = $6 AND done_at IS NULL AND dead_at IS NULL`,
      [job.id, msg, dead, String(backoffMs(job.attempts)), job.attempts, worker]);
    return !r.rowCount ? "lost" : dead ? "dead" : "retry";
  }

  /** Extends the lease of a running attempt; false when the attempt no longer holds the job. */
  async renew(job: Pick<Job, "id" | "attempts">, worker: string): Promise<boolean> {
    const r = await this.db.query(
      `UPDATE job SET locked_until = now() + ($4 || ' milliseconds')::interval
       WHERE id = $1 AND attempts = $2 AND locked_by = $3 AND done_at IS NULL AND dead_at IS NULL`,
      [job.id, job.attempts, worker, String(this.lease)]);
    return !!r.rowCount;
  }

  /**
   * A handler that reaches a customer claims its send before it sends, so a retry of the job (a worker that died, a
   * lease that ran out) can't send it twice: true for the one caller whose claim took. The claim is a mark on the job's
   * own payload. At most once: a worker that dies between the claim and the send loses that send; one whose send
   * throws gives the claim back with `giveBackSend`.
   */
  async claimSend(id: string): Promise<boolean> {
    const r = await this.db.query(`UPDATE job SET payload = payload || '{"mailed": true}' WHERE id = $1 AND NOT (payload ? 'mailed')`, [id]);
    return !!r.rowCount;
  }

  /** Takes back a send's claim, after a send that threw, so the job's retry sends. */
  async giveBackSend(id: string): Promise<void> {
    await this.db.query("UPDATE job SET payload = payload - 'mailed' WHERE id = $1", [id]);
  }

  /** Holds or takes the leader lease `name` for `holder`; true while this holder leads. */
  async lead(name: string, holder: string, ttlMs = 2 * MINUTE): Promise<boolean> {
    const r = await this.db.query<{ holder: string }>(
      `INSERT INTO job_lease (name, holder, until) VALUES ($1, $2, now() + ($3 || ' milliseconds')::interval)
       ON CONFLICT (name) DO UPDATE SET holder = EXCLUDED.holder, until = EXCLUDED.until
         WHERE job_lease.holder = EXCLUDED.holder OR job_lease.until < now()
       RETURNING holder`, [name, holder, String(ttlMs)]);
    return r.rows[0]?.holder === holder;
  }

  /** Queues every scheduled job whose interval has passed since it was last queued; returns the names queued. */
  async due(schedules: Schedule[], now = new Date()): Promise<string[]> {
    const queued: string[] = [];
    for (const s of schedules) {
      const c = await this.db.connect();
      try {
        await c.query("BEGIN");
        const last = (await c.query<{ last_at: Date }>("SELECT last_at FROM job_schedule WHERE name = $1 FOR UPDATE", [s.name])).rows[0]?.last_at;
        if (!last || now.getTime() - last.getTime() >= s.everyMs) {
          await c.query("INSERT INTO job_schedule (name, last_at) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET last_at = EXCLUDED.last_at", [s.name, now]);
          await c.query(
            `INSERT INTO job (id, kind, payload, dedupe) VALUES ($1, $2, $3, $4)
             ON CONFLICT (kind, dedupe) WHERE dedupe IS NOT NULL AND done_at IS NULL AND dead_at IS NULL DO NOTHING`,
            [uuidv7(), s.kind, JSON.stringify(s.payload ?? {}), `schedule:${s.name}`]);
          queued.push(s.name);
        }
        await c.query("COMMIT");
      } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
    }
    return queued;
  }

  /** Per kind: waiting, running, done and dead in the last day; the oldest waiting job's age. For metrics and alerts. */
  async stats(): Promise<{ kind: string; waiting: number; running: number; done_24h: number; dead_24h: number; oldest_wait_s: number | null; last_done_s: number | null }[]> {
    const r = await this.db.query(
      `SELECT kind,
              count(*) FILTER (WHERE done_at IS NULL AND dead_at IS NULL AND (locked_until IS NULL OR locked_until < now()))::int AS waiting,
              count(*) FILTER (WHERE done_at IS NULL AND dead_at IS NULL AND locked_until >= now())::int AS running,
              count(*) FILTER (WHERE done_at > now() - interval '1 day')::int AS done_24h,
              count(*) FILTER (WHERE dead_at > now() - interval '1 day')::int AS dead_24h,
              extract(epoch FROM now() - min(run_at) FILTER (WHERE done_at IS NULL AND dead_at IS NULL AND run_at <= now()))::int AS oldest_wait_s,
              extract(epoch FROM now() - max(done_at))::int AS last_done_s
       FROM job GROUP BY kind ORDER BY kind`);
    return r.rows;
  }

  /** Finished jobs older than `days` go; dead ones are kept as long, so they can be looked at. */
  async prune(days = 14): Promise<number> {
    const r = await this.db.query("DELETE FROM job WHERE coalesce(done_at, dead_at) < now() - ($1 || ' days')::interval", [String(days)]);
    return r.rowCount ?? 0;
  }
}

/**
 * One worker loop: the leader queues what the schedule says, then every worker takes due jobs and runs their handler.
 * A handler that throws fails its attempt. A worker takes only the kinds it has handlers for.
 */
export async function tick(q: JobQueue, o: { worker: string; region: string; schedules: Schedule[]; handlers: Record<string, (payload: Record<string, unknown>, job: { id: string }) => Promise<unknown>>; now?: Date; stop?: () => boolean; log?: (line: Record<string, unknown>) => void }) {
  const log = o.log ?? ((l) => console.log(JSON.stringify(l)));
  if (await q.lead(`scheduler:${o.region}`, o.worker)) {
    const queued = await q.due(o.schedules, o.now);
    if (queued.length) log({ level: "info", msg: "scheduled", region: o.region, jobs: queued });
  }
  let ran = 0;
  // one job at a time, each claimed just before it starts, so its lease starts when it does
  for (let i = 0; i < 5 && !o.stop?.(); i++) {
    const [j] = await q.claim(o.worker, 1, Object.keys(o.handlers));
    if (!j) break;
    ran++;
    const started = Date.now();
    const lost = (error?: unknown) => log({ level: "warn", msg: "attempt lost its lease", region: o.region, kind: j.kind, attempt: j.attempts, ...(error ? { error: scrubText((error as Error).message) } : {}) });
    let warned = false, finished = false; // a renewal still in flight when the handler ends can match no row (the job is done by then): not a loss
    const beat = setInterval(() => {
      q.renew(j, o.worker).then(ok => { if (!ok && !warned && !finished) { warned = true; clearInterval(beat); lost(); } },
        e => log({ level: "warn", msg: "lease renewal failed", region: o.region, kind: j.kind, error: scrubText((e as Error).message) }));
    }, q.leaseMs / 3);
    beat.unref();
    try {
      const h = o.handlers[j.kind];
      if (!h) throw new Error(`no handler for ${j.kind}`);
      const out = await h(j.payload, { id: j.id }).finally(() => { finished = true; });
      if (!(await q.complete(j, o.worker))) { if (!warned) lost(); continue; }
      // a pass that found nothing to do (every count 0) stays out of the log: the per-minute jobs would flood it
      const idle = !!out && typeof out === "object" && Object.values(out).every(v => v === 0);
      if (!idle) log({ level: "info", msg: "job done", region: o.region, kind: j.kind, ms: Date.now() - started, out });
    } catch (e) {
      finished = true;
      const was = await q.fail(j, o.worker, e);
      if (was === "lost") {
        if (!warned) lost(e);
        else log({ level: "warn", msg: "attempt that lost its lease failed", region: o.region, kind: j.kind, attempt: j.attempts, error: scrubText((e as Error).message) });
        continue;
      }
      log({ level: was === "dead" ? "error" : "warn", msg: was === "dead" ? "job dead" : "job retry", region: o.region, kind: j.kind, attempt: j.attempts, error: scrubText((e as Error).message) });
      if (was === "dead") captureError(e, { kind: j.kind, region: o.region, attempts: j.attempts });
    } finally { finished = true; clearInterval(beat); }
  }
  return ran;
}
