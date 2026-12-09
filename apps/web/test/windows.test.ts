import { expect, it } from "vitest";
import { parseWindow } from "../src/lib/windows.ts";

const U = "123e4567-e89b-12d3-a456-426614174000";
it.each([
  ["tracking", "site"], ["tags", "site/tags"], ["sources", "connections"], ["connectors", "connections"],
  ["skills", "agent"], ["knows", "agent/about"], ["security", "access"], ["keep", "keep"],
  [`skill:${U}`, `agent/skill:${U}`], [`team:${U}`, `agent/skill:${U}`], ["src:gsc", "connections/tool:gsc"], ["conn:stripe", "connections/tool:stripe"],
  ["site", "site"], [`agent/skill:${U}`, `agent/skill:${U}`], ["access/rules", "access/rules"],
  ["connections/tool:gsc/actions", "connections/tool:gsc/actions"], ["connections/tool:stripe/disconnect", "connections/tool:stripe/disconnect"],
  ["connections/activity", "connections/activity"], ["connections/all", "connections/all"], ["access/confirm:revoke-key:k_1", "access/confirm:revoke-key:k_1"],
  ["site/keys/server", "site/keys/server"], ["site/keys/new", "site/keys/new"], ["site/confirm:token", "site/confirm:token"],
  ["site/confirm:server-key-delete", "site/confirm:server-key-delete"],
  ["access/requests", "access/requests"], [`access/request:${U}`, `access/request:${U}`], [`access/incident:${U}`, `access/incident:${U}`],
  [`access/confirm:release15:${U}`, `access/confirm:release15:${U}`], [`access/confirm:cancel-invite:${U}`, `access/confirm:cancel-invite:${U}`],
])("%s opens %s", (old, now) => expect(parseWindow(old)).toBe(now));
it.each([undefined, 5, "", "site/../x", "agent/skill:not-a-uuid", "x".repeat(200), "<script>", "site/confirm:other", "site/keys/x", "connections/tool:Stripe", "connections/tool:gsc/other"])("%s is dropped", w => expect(parseWindow(w)).toBeUndefined());

