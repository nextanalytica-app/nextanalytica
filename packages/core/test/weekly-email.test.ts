import { describe, expect, it } from "vitest";
import { onByDefault, projectLang } from "../src/weekly-email.ts";

describe("the weekly email's defaults", () => {
  it("on for owners and admins, off for members", () => {
    expect(onByDefault("owner")).toBe(true);
    expect(onByDefault("admin")).toBe(true);
    expect(onByDefault("member")).toBe(false);
  });

  it("a project's language: Ukrainian for a Kyiv time zone or a .ua domain, else English", () => {
    expect(projectLang({ tz: "Europe/Kyiv", domain: "shop.example" })).toBe("uk");
    expect(projectLang({ tz: "Europe/Kiev", domain: null })).toBe("uk");
    expect(projectLang({ tz: "Europe/Berlin", domain: "kava.com.ua" })).toBe("uk");
    expect(projectLang({ tz: "Europe/Berlin", domain: "northwind.example" })).toBe("en");
  });
});
