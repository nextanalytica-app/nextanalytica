/**
 * The admin doors: the App API writes the key list and sends mail through the Worker, with the admin token only.
 */
import { describe, expect, it } from "vitest";
import { admin, fromAddress, sameToken, type AdminEnv, type MailBinding } from "../src/admin";
import worker, { type Env } from "../src/index";

const TOKEN = "adm_" + "t".repeat(40);
const call = (path: string, body: unknown, auth: string | null = `Bearer ${TOKEN}`, method = "POST") =>
  new Request(`https://t.nextanalytica.app${path}`, { method, headers: auth ? { authorization: auth, "content-type": "application/json" } : { "content-type": "application/json" },
    body: method === "GET" ? undefined : typeof body === "string" ? body : JSON.stringify(body) });

function fakeKv() {
  const ops: [string, string, string?][] = [];
  const kv = { put: async (k: string, v: string) => void ops.push(["put", k, v]), delete: async (k: string) => void ops.push(["delete", k]) } as unknown as AdminEnv["KEYS"];
  return { ops, kv };
}
function fakeMail(fail?: Error) {
  const sent: Parameters<MailBinding["send"]>[0][] = [];
  const EMAIL: MailBinding = { send: async (m) => { if (fail) throw fail; sent.push(m); return { messageId: "m1" }; } };
  return { sent, EMAIL };
}
const run = (req: Request, env: AdminEnv) => admin(req, new URL(req.url).pathname, env);

describe("the admin doors", () => {
  it("don't exist without ADMIN_TOKEN, and want the right bearer", async () => {
    const { kv, ops } = fakeKv();
    expect((await run(call("/_admin/keys", { op: "remove", key: "k" }), { KEYS: kv }))!.status).toBe(404);
    expect((await run(call("/_admin/mail", { to: "a@b.io", subject: "s", text: "t" }), { KEYS: kv }))!.status).toBe(404);
    const env = { KEYS: kv, ADMIN_TOKEN: TOKEN };
    expect((await run(call("/_admin/keys", { op: "remove", key: "k" }, null), env))!.status).toBe(401);
    expect((await run(call("/_admin/keys", { op: "remove", key: "k" }, `Bearer ${TOKEN}x`), env))!.status).toBe(401);
    expect((await run(call("/_admin/keys", { op: "remove", key: "k" }, `Bearer ${TOKEN.slice(1)}`), env))!.status).toBe(401);
    expect((await run(call("/_admin/keys", { op: "remove", key: "k" }, TOKEN), env))!.status).toBe(401); // no "Bearer "
    expect((await run(call("/_admin/keys", null, `Bearer ${TOKEN}`, "GET"), env))!.status).toBe(405);
    expect((await run(call("/_admin/other", {}), env))!.status).toBe(404);
    expect(await run(call("/e", {}), env)).toBeNull(); // not an admin path: the other routes answer
    expect(ops).toEqual([]);
  });

  it("compares tokens by their digests", async () => {
    expect(await sameToken(TOKEN, TOKEN)).toBe(true);
    expect(await sameToken("", TOKEN)).toBe(false);
    expect(await sameToken(TOKEN + "x", TOKEN)).toBe(false);
  });

  it("each key op writes the same layout as Cloudflare's REST API did", async () => {
    const { kv, ops } = fakeKv(), env = { KEYS: kv, ADMIN_TOKEN: TOKEN };
    const entry = { projectId: "p1", domain: "northwind.io", tz: "Europe/Kyiv" };
    for (const body of [
      { op: "put", key: "na_northwind", value: entry },
      { op: "remove", key: "na_northwind" },
      { op: "putPreview", key: "hk1", value: { projectId: "p1", domains: ["northwind.io"] } },
      { op: "removePreview", key: "hk1" },
      { op: "putServerKey", key: "ab12", value: { key: "na_northwind" } },
      { op: "removeServerKey", key: "ab12" },
    ]) expect((await run(call("/_admin/keys", body), env))!.status).toBe(204);
    expect(ops).toEqual([
      ["put", "na_northwind", JSON.stringify(entry)],
      ["delete", "na_northwind"],
      ["put", "pv:hk1", JSON.stringify({ projectId: "p1", domains: ["northwind.io"] })],
      ["delete", "pv:hk1"],
      ["put", "srv:ab12", JSON.stringify({ key: "na_northwind" })],
      ["delete", "srv:ab12"],
    ]);
  });

  it("refuses bad key bodies, writing nothing", async () => {
    const { kv, ops } = fakeKv(), env = { KEYS: kv, ADMIN_TOKEN: TOKEN };
    for (const body of ["not json", "[1]", { op: "drop", key: "k" }, { op: "remove" }, { op: "remove", key: "" }, { op: "remove", key: "k".repeat(201) },
      { op: "put", key: "k" }, { op: "put", key: "k", value: [1] }, { op: "putPreview", key: "k", value: "x" }, { op: "putServerKey", key: "h", value: {} },
      { op: "putServerKey", key: "h", value: { key: 7 } }]) expect((await run(call("/_admin/keys", body), env))!.status).toBe(400);
    expect(ops).toEqual([]);
  });

  it("mail goes through the EMAIL binding, plain text from MAIL_FROM", async () => {
    const { kv } = fakeKv(), { sent, EMAIL } = fakeMail();
    const env = { KEYS: kv, ADMIN_TOKEN: TOKEN, EMAIL, MAIL_FROM: "nextanalytica <hello@nextanalytica.app>" };
    expect((await run(call("/_admin/mail", { to: "anna@x.io", subject: "Sign in", text: "Here is your link" }), env))!.status).toBe(204);
    expect(sent).toEqual([{ from: { name: "nextanalytica", email: "hello@nextanalytica.app" }, to: "anna@x.io", subject: "Sign in", text: "Here is your link" }]);
  });

  it("mail may carry an HTML version and the two unsubscribe headers, nothing else", async () => {
    const { kv } = fakeKv(), { sent, EMAIL } = fakeMail();
    const env = { KEYS: kv, ADMIN_TOKEN: TOKEN, EMAIL, MAIL_FROM: "hello@nextanalytica.app" };
    const headers = { "List-Unsubscribe": "<https://eu.nextanalytica.app/api/projects/p/weekly-email/unsubscribe?m=a&t=1.x>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
    const html = `<p>${"x".repeat(60_000)}</p>`;
    expect((await run(call("/_admin/mail", { to: "anna@x.io", subject: "Your week", text: "t", html, headers }), env))!.status).toBe(204);
    expect(sent).toEqual([{ from: "hello@nextanalytica.app", to: "anna@x.io", subject: "Your week", text: "t", html, headers }]);
    for (const body of [{ html: 7 }, { html: "x".repeat(150_001) }, { headers: { Bcc: "z@y.io" } }, { headers: { "List-Unsubscribe": "<a>\r\nBcc: z@y.io" } },
      { headers: ["List-Unsubscribe"] }, { headers: { "List-Unsubscribe": 1 } }]) expect((await run(call("/_admin/mail", { to: "a@x.io", subject: "s", text: "t", ...body }), env))!.status).toBe(400);
    expect(sent).toHaveLength(1);
  });

  it("refuses bad mail bodies; without the binding 503; a failed send 502, never echoing the message", async () => {
    const { kv } = fakeKv(), { sent, EMAIL } = fakeMail();
    const env = { KEYS: kv, ADMIN_TOKEN: TOKEN, EMAIL, MAIL_FROM: "hello@nextanalytica.app" };
    for (const body of [{ to: "a@x.io, b@x.io", subject: "s", text: "t" }, { to: ["a@x.io"], subject: "s", text: "t" }, { to: "Anna <a@x.io>", subject: "s", text: "t" },
      { to: "a@x.io", subject: "s".repeat(201), text: "t" }, { to: "a@x.io", subject: "s\r\nBcc: z@y.io", text: "t" }, { to: "a@x.io", subject: "s", text: "t".repeat(20_001) },
      { to: "a@x.io", subject: "s" }, { subject: "s", text: "t" }]) expect((await run(call("/_admin/mail", body), env))!.status).toBe(400);
    expect(sent).toEqual([]);
    expect((await run(call("/_admin/mail", { to: "a@x.io", subject: "s", text: "t" }), { KEYS: kv, ADMIN_TOKEN: TOKEN, MAIL_FROM: "hello@nextanalytica.app" }))!.status).toBe(503);
    const failing = fakeMail(Object.assign(new Error("Sender domain not available"), { code: "E_SENDER_DOMAIN_NOT_AVAILABLE" }));
    const r = (await run(call("/_admin/mail", { to: "anna@x.io", subject: "Secret subject", text: "secret link" }), { ...env, EMAIL: failing.EMAIL }))!;
    expect(r.status).toBe(502);
    const said = await r.text();
    expect(said).toBe("mail not sent");
  });

  it("reads MAIL_FROM with or without a name", () => {
    expect(fromAddress("nextanalytica <hello@nextanalytica.app>")).toEqual({ name: "nextanalytica", email: "hello@nextanalytica.app" });
    expect(fromAddress("hello@nextanalytica.app")).toBe("hello@nextanalytica.app");
    expect(fromAddress("<hello@nextanalytica.app>")).toBe("hello@nextanalytica.app");
  });

  it("the Worker answers them before its other routes, with no CORS", async () => {
    const { kv, ops } = fakeKv();
    const env = { KEYS: kv, ADMIN_TOKEN: TOKEN } as unknown as Env, ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    const r = await worker.fetch(call("/_admin/keys", { op: "remove", key: "na_northwind" }), env, ctx);
    expect(r.status).toBe(204);
    expect(r.headers.get("access-control-allow-origin")).toBeNull();
    const pre = await worker.fetch(call("/_admin/keys", null, null, "OPTIONS"), env, ctx);
    expect(pre.status).toBe(401);
    expect(pre.headers.get("access-control-allow-origin")).toBeNull();
    expect(ops).toEqual([["delete", "na_northwind"]]);
  });
});
