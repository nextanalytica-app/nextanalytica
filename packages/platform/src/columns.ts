import { createHash } from "node:crypto";

/**
 * The column store for events: ClickHouse in production, rows in memory. Inserts are append-only; reads are
 * always for one project (the project is first in the sort key, and every query is built with it).
 */
export type Row = Record<string, string | number | boolean | null>;

export interface ColumnStore {
  /** Closes the connection (the drivers; the fakes have nothing to close). */
  close?(): Promise<void>;
  insert(table: string, rows: Row[]): Promise<void>;
  /** A statement with no rows back (schema); the memory store has nothing to do. */
  command?(sql: string): Promise<void>;
  /** Removes one project's rows that match (a re-import replacing what it brought before). Columns are names; values are bound. */
  deleteRows?(table: string, match: { project_id: string } & Record<string, string>): Promise<void>;
  /** Schema work only: a read of the store's own tables (system tables), never of a project's rows. */
  admin?(sql: string): Promise<Row[]>;
  /** A parametrised query; `projectId` is required and bound by the store, never interpolated. */
  query<T extends Row = Row>(sql: string, params: { projectId: string } & Record<string, string | number>): Promise<T[]>;
  /**
   * A query whose answer (or whose input) is a file format, as bytes: `… FORMAT Parquet` out for the archive,
   * `INSERT … FORMAT Parquet` with a body in. Bound values like `query`; the project is always one of them.
   */
  raw?(sql: string, params: { projectId: string } & Record<string, string | number>, body?: Uint8Array): Promise<Uint8Array>;
  /** The project's time zone its reports count days in, when this store was made for one project. */
  readonly tz?: string;
  /**
   * Makes the database hold each project's rows apart. Two users of its own: a project reader (every table with a
   * `project_id`, read-only, one project's rows by a row policy keyed on the setting `SQL_project`) that `query` then runs as,
   * and a sandbox user (the rollups only, the same policy, the agents' SQL limits). Run after the schema.
   */
  secure?(): Promise<void>;
  /** Drops what `secure` made (tests). */
  unsecure?(): Promise<void>;
  /** The agents' SQL, as the sandbox user, for one project; only on a store that `secure` set up. */
  sandbox?(sql: string, projectId: string): Promise<Row[]>;
}

/** Memory: keeps rows per table; queries are answered by a small evaluator for the shapes the analytics package builds. */
export class MemoryColumns implements ColumnStore {
  readonly tables = new Map<string, Row[]>();
  /** Plugged in by @nextanalytica/analytics so the memory store runs the same queries without SQL. */
  evaluate?: (sql: string, params: Record<string, string | number>, rows: Map<string, Row[]>) => Row[];
  async insert(table: string, rows: Row[]) { const t = this.tables.get(table) ?? []; t.push(...rows); this.tables.set(table, t); }
  async deleteRows(table: string, match: { project_id: string } & Record<string, string>) {
    this.tables.set(table, (this.tables.get(table) ?? []).filter((r) => !Object.entries(match).every(([k, v]) => r[k] === v)));
  }
  async query<T extends Row = Row>(sql: string, params: { projectId: string } & Record<string, string | number>) {
    if (!params.projectId) throw new Error("A column query needs a project");
    if (!this.evaluate) throw new Error("No evaluator for the memory column store");
    return this.evaluate(sql, withTz(sql, params), this.tables) as T[];
  }
}

/** A query that counts days in a zone gets UTC unless it was given one. */
const withTz = <P extends Record<string, string | number>>(sql: string, p: P): P => (sql.includes("{tz:String}") && !p.tz ? { ...p, tz: "UTC" } : p);

/**
 * The store as one project sees it: every query that counts days counts them in the project's zone. Pass the
 * zone ClickHouse knows ("Europe/Kyiv").
 */
export function withTimezone(c: ColumnStore, tz: string): ColumnStore {
  const add = <P extends Record<string, string | number>>(p: P): P => ({ ...p, tz: (p as Record<string, unknown>).tz ?? tz });
  return Object.assign(Object.create(c) as ColumnStore, {
    tz,
    query: (sql: string, params: { projectId: string } & Record<string, string | number>) => c.query(sql, add(params)),
    ...(c.raw ? { raw: (sql: string, params: { projectId: string } & Record<string, string | number>, body?: Uint8Array) => c.raw!(sql, add(params), body) } : {}),
  });
}

/** The rollups the agents' SQL may read, and the limits it runs under, which are its user's and can't be lifted. */
const SANDBOX_TABLES = ["sessions", "daily", "hourly"];
const SANDBOX_LIMITS = "max_execution_time = 5, max_result_rows = 1000, result_overflow_mode = 'break', max_rows_to_read = 50000000, max_memory_usage = 1000000000";

/**
 * The database's own users for reads: their names come from the database's, and their passwords from the full
 * user's, so there is no new secret to keep (whoever has the full user's password has everything anyway).
 */
export function readerOf(url: string, kind: "project" | "sandbox") {
  const u = new URL(url);
  const db = u.pathname.length > 1 ? u.pathname.slice(1) : "default";
  const user = `na_${db}_${kind}`;
  // ClickHouse Cloud asks for upper and lower case, a digit and a sign; the hash alone is lower-case hex.
  const password = `Sc-${createHash("sha256").update(`${decodeURIComponent(u.password)}\n${db}\n${kind}`).digest("hex")}-Rd`;
  const r = new URL(url);
  r.username = user; r.password = password;
  return { db, user, password, url: r.toString() };
}

/**
 * ClickHouse (@clickhouse/client). Verified at handoff. `scoped`: once `secure` has run, project reads go through
 * the database's project reader, so the database itself keeps a read to one project whatever its SQL says.
 */
export async function clickhouseColumns(url: string, opts: { scoped?: boolean } = {}): Promise<ColumnStore> {
  const { createClient } = await import("@clickhouse/client");
  const c = createClient({ url });
  const project = readerOf(url, "project"), box = readerOf(url, "sandbox");
  let reader: ReturnType<typeof createClient> | undefined, sandbox: ReturnType<typeof createClient> | undefined;
  const one = (projectId: string) => ({ SQL_project: projectId }) as never;
  const ident = /^[A-Za-z0-9_]+$/;
  return {
    insert: async (table, rows) => { await c.insert({ table, values: rows, format: "JSONEachRow" }); },
    query: async (sql, params) => {
      if (!params.projectId) throw new Error("A column query needs a project");
      const r = await (reader ?? c).query({ query: sql, query_params: withTz(sql, params), format: "JSONEachRow", ...(reader ? { clickhouse_settings: one(params.projectId) } : {}) });
      return (await r.json()) as never;
    },
    ...(opts.scoped ? {
      secure: async () => {
        if (!ident.test(project.db)) throw new Error("Not a database name");
        const tables = (await (await c.query({ query: "SELECT DISTINCT table AS t FROM system.columns WHERE database = currentDatabase() AND name = 'project_id' AND table IN (SELECT name FROM system.tables WHERE database = currentDatabase() AND engine NOT IN ('MaterializedView', 'View'))", format: "JSONEachRow" })).json()) as { t: string }[];
        const run = (query: string) => c.command({ query });
        for (const [u, extra] of [[project, ""], [box, `, ${SANDBOX_LIMITS}`]] as const) {
          // A user per kind, read-only, its project set per query by the API alone (a setting it may change while read-only).
          await run(`CREATE USER IF NOT EXISTS ${u.user} IDENTIFIED WITH sha256_password BY '${u.password}' DEFAULT DATABASE ${project.db}`);
          await run(`ALTER USER ${u.user} IDENTIFIED WITH sha256_password BY '${u.password}' DEFAULT DATABASE ${project.db} SETTINGS readonly = 1, SQL_project = '' CHANGEABLE_IN_READONLY${extra}`);
        }
        for (const { t } of tables) {
          if (!ident.test(t)) continue;
          await run(`CREATE ROW POLICY OR REPLACE na_one_project ON ${project.db}.${t} USING project_id = getSetting('SQL_project') TO ${project.user}, ${box.user}`);
          await run(`GRANT SELECT ON ${project.db}.${t} TO ${project.user}`);
          if (SANDBOX_TABLES.includes(t)) await run(`GRANT SELECT ON ${project.db}.${t} TO ${box.user}`);
        }
        reader ??= createClient({ url: project.url });
        sandbox ??= createClient({ url: box.url });
      },
      unsecure: async () => {
        await reader?.close(); await sandbox?.close(); reader = sandbox = undefined;
        const pols = (await (await c.query({ query: `SELECT short_name AS n, table AS t FROM system.row_policies WHERE database = {db:String}`, query_params: { db: project.db }, format: "JSONEachRow" })).json()) as { n: string; t: string }[];
        for (const p of pols) await c.command({ query: `DROP ROW POLICY IF EXISTS ${p.n} ON ${project.db}.${p.t}` });
        await c.command({ query: `DROP USER IF EXISTS ${project.user}, ${box.user}` });
      },
      sandbox: async (sql: string, projectId: string) => {
        if (!sandbox) throw new Error("The sandbox user isn't set up");
        return (await (await sandbox.query({ query: sql, query_params: { projectId }, format: "JSONEachRow", clickhouse_settings: one(projectId) })).json()) as Row[];
      },
    } : {}),
    command: async (sql) => { await c.command({ query: sql }); },
    admin: async (sql) => (await (await c.query({ query: sql, format: "JSONEachRow" })).json()) as Row[],
    deleteRows: async (table, match) => {
      // Plain identifiers only (letters, digits after the first, underscores): "events_v1" is a table too.
      const name = /^[a-z_][a-z0-9_]*$/;
      if (!name.test(table) || !Object.keys(match).every((k) => name.test(k))) throw new Error("Not a table or column name");
      // A lightweight delete, bound values; the project is always one of them.
      await c.command({ query: `DELETE FROM ${table} WHERE ${Object.keys(match).map((k) => `${k} = {${k}:String}`).join(" AND ")}`, query_params: match });
    },
    raw: async (sql, params, body) => {
      if (!params.projectId) throw new Error("A column query needs a project");
      // Over HTTP directly: the client parses formats it knows, and these are files to pass through untouched.
      const u = new URL(url);
      const q = new URLSearchParams({ query: sql, ...(u.pathname.length > 1 ? { database: u.pathname.slice(1) } : {}) });
      for (const [k, v] of Object.entries(params)) q.set(`param_${k}`, String(v));
      const auth: Record<string, string> = u.username ? { authorization: `Basic ${Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString("base64")}` } : {};
      const r = await fetch(`${u.protocol}//${u.host}/?${q}`, { method: "POST", headers: auth, ...(body ? { body: body as never } : {}) });
      if (!r.ok) throw new Error(`ClickHouse: ${(await r.text()).slice(0, 300)}`);
      return new Uint8Array(await r.arrayBuffer());
    },
    close: async () => { await reader?.close(); await sandbox?.close(); await c.close(); },
  };
}
