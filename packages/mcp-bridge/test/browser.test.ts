import { describe, expect, it } from "vitest";
import { browserCommand } from "../src/browser.ts";

const url = new URL("https://mcp.example.test/authorize?response_type=code&client_id=abc&state=x%26y");

describe("opening the browser", () => {
  it("on Windows hands the whole address to the URL handler, not to cmd (which splits at &)", () => {
    const [cmd, args] = browserCommand("win32", url);
    expect(cmd).toBe("rundll32");
    expect(args).toEqual(["url.dll,FileProtocolHandler", url.href]);
  });
  it("on macOS and Linux uses open and xdg-open with the address as one argument", () => {
    expect(browserCommand("darwin", url)).toEqual(["open", [url.href]]);
    expect(browserCommand("linux", url)).toEqual(["xdg-open", [url.href]]);
  });
});
