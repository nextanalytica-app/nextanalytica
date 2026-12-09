import { describe, expect, it, vi } from "vitest";
import { DevMailer } from "../src/index.ts";
import { EdgeMailer, LogMailer, mailerFromEnv, PostmarkMailer, ResendMailer } from "../src/mailers.ts";

const capture = (status = 200) => {
  const seen: { url: string; headers: Record<string, string>; body: any }[] = [];
  const f = (async (url: string, init: RequestInit) => { seen.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) }); return new Response("{}", { status }); }) as unknown as typeof fetch;
  return { seen, f };
};

describe("mailers", () => {
  it("picks the provider from MAILER, and refuses the console in production", () => {
    expect(mailerFromEnv({ MAILER: "postmark", POSTMARK_TOKEN: "t", MAIL_FROM: "a@b.io" })).toBeInstanceOf(PostmarkMailer);
    expect(mailerFromEnv({ MAILER: "resend", RESEND_API_KEY: "k", MAIL_FROM: "a@b.io" })).toBeInstanceOf(ResendMailer);
    expect(mailerFromEnv({})).toBeInstanceOf(DevMailer);
    expect(() => mailerFromEnv({ NODE_ENV: "production" })).toThrow(/needs a real mail provider/);
    expect(() => mailerFromEnv({ MAILER: "resend", MAIL_FROM: "a@b.io" })).toThrow(/RESEND_API_KEY is not set/);
    expect(() => mailerFromEnv({ MAILER: "smtp" })).toThrow(/Unknown MAILER/);
  });

  it("sends plain text from our address", async () => {
    const pm = capture();
    await new PostmarkMailer("tok", "nextanalytica <hi@nextanalytica.app>", pm.f).send("anna@x.io", "Sign in", "Here is your link");
    expect(pm.seen[0]).toMatchObject({ url: "https://api.postmarkapp.com/email", headers: { "X-Postmark-Server-Token": "tok" },
      body: { From: "nextanalytica <hi@nextanalytica.app>", To: "anna@x.io", Subject: "Sign in", TextBody: "Here is your link" } });
    const rs = capture();
    await new ResendMailer("key", "hi@nextanalytica.app", rs.f).send("anna@x.io", "Sign in", "Here is your link");
    expect(rs.seen[0]).toMatchObject({ url: "https://api.resend.com/emails", headers: { authorization: "Bearer key" }, body: { to: ["anna@x.io"], text: "Here is your link" } });
  });

  it("MAILER=log writes each email to the log, only where allowed", async () => {
    expect(mailerFromEnv({ MAILER: "log" })).toBeInstanceOf(LogMailer);
    expect(() => mailerFromEnv({ NODE_ENV: "production", MAILER: "log" })).toThrow(/MAILER=log needs SELF_HOSTED=on in production/);
    expect(() => mailerFromEnv({ NODE_ENV: "production", MAILER: "log", SELF_HOSTED: "off" })).toThrow(/MAILER=log needs SELF_HOSTED=on in production/);
    expect(() => mailerFromEnv({ NODE_ENV: "production", MAILER: "log", SELF_HOSTED: "true" })).toThrow(/MAILER=log needs SELF_HOSTED=on in production/);
    const m = mailerFromEnv({ NODE_ENV: "production", MAILER: "log", SELF_HOSTED: "on" });
    expect(m).toBeInstanceOf(LogMailer);
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await m.send("anna@x.io", "Sign in", "Here is your link", { html: "<p>x</p>", headers: { "List-Unsubscribe": "<u>" } });
      expect(spy.mock.calls).toEqual([['{"level":"info","msg":"mail","to":"anna@x.io","subject":"Sign in","text":"Here is your link"}']]);
    } finally { spy.mockRestore(); }
    expect(() => mailerFromEnv({ MAILER: "smtp" })).toThrow(/Unknown MAILER/);
  });

  it("MAILER=edge posts to the edge Worker's admin door with its token", async () => {
    expect(mailerFromEnv({ MAILER: "edge", EDGE_ADMIN_URL: "https://t.nextanalytica.app", EDGE_ADMIN_TOKEN: "adm" })).toBeInstanceOf(EdgeMailer);
    expect(() => mailerFromEnv({ MAILER: "edge", EDGE_ADMIN_URL: "https://t.nextanalytica.app" })).toThrow(/EDGE_ADMIN_TOKEN is not set/);
    expect(() => mailerFromEnv({ MAILER: "edge", EDGE_ADMIN_TOKEN: "adm" })).toThrow(/EDGE_ADMIN_URL is not set/);
    const c = capture();
    await mailerFromEnv({ MAILER: "edge", EDGE_ADMIN_URL: "https://t.nextanalytica.app/", EDGE_ADMIN_TOKEN: "adm" }, c.f).send("anna@x.io", "Sign in", "Here is your link");
    expect(c.seen[0]).toEqual({ url: "https://t.nextanalytica.app/_admin/mail", headers: expect.objectContaining({ authorization: "Bearer adm" }),
      body: { to: "anna@x.io", subject: "Sign in", text: "Here is your link" } });
    await expect(new EdgeMailer("https://t.nextanalytica.app", "adm_secret", capture(502).f).send("anna@x.io", "s", "t")).rejects.toThrow(/^mail provider answered 502$/);
  });

  it("an HTML version and the unsubscribe headers go along when given, to every provider", async () => {
    const extra = { html: "<p>Your week</p>", headers: { "List-Unsubscribe": "<https://eu.x.io/u?t=1>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } };
    const pm = capture();
    await new PostmarkMailer("tok", "hi@x.io", pm.f).send("anna@x.io", "Week", "Your week", extra);
    expect(pm.seen[0]!.body).toMatchObject({ TextBody: "Your week", HtmlBody: "<p>Your week</p>",
      Headers: [{ Name: "List-Unsubscribe", Value: "<https://eu.x.io/u?t=1>" }, { Name: "List-Unsubscribe-Post", Value: "List-Unsubscribe=One-Click" }] });
    const rs = capture();
    await new ResendMailer("key", "hi@x.io", rs.f).send("anna@x.io", "Week", "Your week", extra);
    expect(rs.seen[0]!.body).toMatchObject({ text: "Your week", html: "<p>Your week</p>", headers: extra.headers });
    const ed = capture();
    await new EdgeMailer("https://t.x.io", "adm", ed.f).send("anna@x.io", "Week", "Your week", extra);
    expect(ed.seen[0]!.body).toEqual({ to: "anna@x.io", subject: "Week", text: "Your week", ...extra });
    // without them, the bodies are as before: plain text only
    const plain = capture();
    await new EdgeMailer("https://t.x.io", "adm", plain.f).send("anna@x.io", "s", "t");
    expect(plain.seen[0]!.body).toEqual({ to: "anna@x.io", subject: "s", text: "t" });
  });

  it("the console mailer keeps each send whole for tests", async () => {
    const m = new DevMailer(true);
    await m.send("anna@x.io", "Week", "Your week", { html: "<p>Your week</p>" });
    expect(m.last.get("anna@x.io")).toBe("Your week");
    expect(m.sent).toEqual([{ to: "anna@x.io", subject: "Week", text: "Your week", html: "<p>Your week</p>" }]);
  });

  it("a refused send says the status, never the address", async () => {
    const bad = capture(422);
    await expect(new ResendMailer("key", "hi@x.io", bad.f).send("anna@x.io", "s", "t")).rejects.toThrow(/^mail provider answered 422$/);
  });
});
