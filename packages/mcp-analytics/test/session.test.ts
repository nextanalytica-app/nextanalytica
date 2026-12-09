import { describe, expect, it } from "vitest";
import { clientOf, sessionOf } from "../src/session.js";

const MIN = 60_000, T0 = 1_765_280_000_000;
const TP = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";

describe("sessionOf", () => {
  it("the transport's id wins", () => {
    expect(sessionOf({ transport: "t1", meta: { traceparent: TP }, client: "cursor", now: T0 }, new Map())).toEqual({ session: "t1", session_source: "transport" });
  });
  it("a long transport id is cut to the edge's 200 characters", () => {
    expect(sessionOf({ transport: "t".repeat(300), now: T0 }, new Map()).session).toHaveLength(200);
  });
  it("the trace id of a traceparent is next", () => {
    expect(sessionOf({ meta: { traceparent: TP }, now: T0 }, new Map())).toEqual({ session: "4bf92f3577b34da6a3ce929d0e0e4736", session_source: "traceparent" });
  });
  it.each(["nope", "00-4bf92f35-00f067aa0ba902b7-01", `00-${"0".repeat(32)}-00f067aa0ba902b7-01`, 7])("a malformed traceparent (%s) falls to idle", tp => {
    expect(sessionOf({ meta: { traceparent: tp }, client: "c", now: T0 }, new Map()).session_source).toBe("idle");
  });
  it("idle: calls under 30 minutes apart from one client share an id, a longer gap makes a new one", () => {
    const idle = new Map(), key = { client: "cursor" };
    const a = sessionOf({ ...key, now: T0 }, idle), b = sessionOf({ ...key, now: T0 + 29 * MIN }, idle), c = sessionOf({ ...key, now: T0 + 29 * MIN + 31 * MIN }, idle);
    expect(a.session_source).toBe("idle");
    expect(b.session).toBe(a.session);
    expect(c.session).not.toBe(a.session);
    expect(sessionOf({ ...key, now: T0 + 60 * MIN + 1 }, idle).session).toBe(c.session);
  });
  it("idle: another client gets another id", () => {
    const idle = new Map();
    const a = sessionOf({ client: "cursor", now: T0 }, idle).session;
    expect(sessionOf({ client: "claude-ai", now: T0 }, idle).session).not.toBe(a);
  });
  it("idle: without a client there is still one id", () => {
    const idle = new Map();
    expect(sessionOf({ now: T0 }, idle).session).toBe(sessionOf({ now: T0 + MIN }, idle).session);
  });
  it("idle: the map stays bounded however many clients call", () => {
    const idle = new Map();
    for (let i = 0; i < 5000; i++) sessionOf({ client: `c${i}`, now: T0 + i }, idle);
    expect(idle.size).toBeLessThanOrEqual(1000);
  });
});

describe("clientOf", () => {
  it("initialize first", () => {
    expect(clientOf({ name: "cursor", version: "2.3.1" }, { "io.modelcontextprotocol/clientInfo": { name: "other", version: "9" } }))
      .toEqual({ client: "cursor", client_version: "2.3.1", client_source: "initialize" });
  });
  it("then the request's meta", () => {
    expect(clientOf(undefined, { "io.modelcontextprotocol/clientInfo": { name: "claude-ai", version: "1.0" } })).toEqual({ client: "claude-ai", client_version: "1.0", client_source: "meta" });
  });
  it("else none, with no client", () => {
    const none = clientOf(undefined, {});
    expect(none).toEqual({ client_source: "none" });
    expect(none).not.toHaveProperty("client");
    expect(clientOf({}, { "io.modelcontextprotocol/clientInfo": "x" })).toEqual({ client_source: "none" });
  });
  it("cuts a name and a version to the edge's limits and leaves out an empty version", () => {
    const c = clientOf({ name: "n".repeat(150), version: "v".repeat(80) }, undefined);
    expect([c.client?.length, c.client_version?.length]).toEqual([100, 64]);
    expect(clientOf({ name: "x", version: "" }, undefined)).toEqual({ client: "x", client_source: "initialize" });
  });
});
