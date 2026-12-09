import { describe, expect, it } from "vitest";
import { errorReporter, parseDsn } from "../src/errors";

describe("the error tracker", () => {
  it("reads a Sentry/GlitchTip DSN; none means off", () => {
    expect(parseDsn("https://k1@errors.example.com/9")).toEqual({ endpoint: "https://errors.example.com/api/9/envelope/", key: "k1" });
    expect(parseDsn("")).toBeNull();
    expect(() => parseDsn("nonsense")).toThrow(/DSN/);
  });

  it("sends an envelope per error, redacted, once a minute per message, never the arguments", async () => {
    const sent: { url: string; headers: Record<string, string>; body: string }[] = [];
    const r = errorReporter({ dsn: "https://k1@errors.example.com/9", service: "api", environment: "test", fetch: (async (url: string, init: RequestInit) => { sent.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) }); return new Response(null, { status: 200 }); }) as unknown as typeof fetch })!;
    r.capture("job failed", { job: "outcomes", error: "connect ECONNREFUSED mysql://root:hunter2@db:3306/x and sk-ant-api03-abcdefghijk" });
    r.capture("job failed", { job: "outcomes", error: "again" });
    r.capture(new Error("boom"), { op: "billing" });
    await r.flush();
    expect(sent.length).toBe(2);
    expect(sent[0]!.url).toBe("https://errors.example.com/api/9/envelope/");
    expect(sent[0]!.headers["x-sentry-auth"]).toMatch(/sentry_key=k1/);
    expect(sent[0]!.body).not.toMatch(/hunter2|sk-ant-api03/);
    const [, item, event] = sent[1]!.body.split("\n");
    expect(JSON.parse(item!)).toEqual({ type: "event" });
    const ev = JSON.parse(event!);
    expect(ev.exception.values[0]).toMatchObject({ type: "Error", value: "boom" });
    expect(ev.tags).toMatchObject({ service: "api" });
  });

  it("sends a message with its level, its fingerprint and tags, redacted (an alert: one issue, however often it fires)", async () => {
    const sent: string[] = [];
    const r = errorReporter({ dsn: "https://k1@errors.example.com/9", service: "worker", environment: "test", fetch: (async (_url: string, init: RequestInit) => { sent.push(String(init.body)); return new Response(null, { status: 200 }); }) as unknown as typeof fetch })!;
    r.message("alert: ingest stopped", { level: "warning", fingerprint: ["alert", "ingest_stopped", "eu"], tags: { alert: "ingest_stopped" }, extra: { url: "postgres://u:hunter2@db/x" } });
    r.message("alert: ingest stopped", { level: "warning", fingerprint: ["alert", "ingest_stopped", "eu"] }); // the caller throttles, not the reporter
    await r.flush();
    expect(sent.length).toBe(2);
    const ev = JSON.parse(sent[0]!.split("\n")[2]!);
    expect(ev).toMatchObject({ level: "warning", fingerprint: ["alert", "ingest_stopped", "eu"], message: { formatted: "alert: ingest stopped" }, tags: { service: "worker", alert: "ingest_stopped" } });
    expect(sent[0]).not.toMatch(/hunter2/);
  });

  it("is a no-op without a DSN", () => {
    expect(errorReporter({ dsn: undefined, service: "api", environment: "x" })).toBeNull();
  });
});
