import { describe, expect, it } from "vitest";
import { aiSourceOf, CHANNELS, classify, heardAi } from "../src/channels";

/** §7.6's channels, in their fixed order of rules: the click id and `utm_medium` first, then the referrer lists. */
describe("channels", () => {
  const ch = (r: string, u: { s?: string; m?: string } = {}, ck = "") => classify(r, u, ck).channel;

  it("has the taxonomy's eleven channels in order", () => {
    expect(CHANNELS).toEqual(["Paid search", "Paid social", "AI assistants", "Organic search", "Organic social", "Email", "Referral", "Display", "Affiliates", "Direct", "Other"]);
  });

  it("an ad click id decides first, whatever the referrer or tags say", () => {
    expect(ch("https://www.google.com/", {}, "gclid")).toBe("Paid search");
    expect(ch("", { s: "newsletter", m: "email" }, "msclkid")).toBe("Paid search");
    expect(ch("https://chatgpt.com/", {}, "wbraid")).toBe("Paid search");
    expect(ch("https://www.tiktok.com/", {}, "ttclid")).toBe("Paid social");
    expect(ch("https://www.linkedin.com/", {}, "li_fat_id")).toBe("Paid social");
    // fbclid rides on every Facebook link, paid or not: the referrer decides.
    expect(ch("https://l.facebook.com/", {}, "fbclid")).toBe("Organic social");
    expect(ch("https://www.google.com/", {}, "srsltid")).toBe("Organic search");
    // ChatGPT Ads' click id: an ad, shown in an AI assistant, so paid and ChatGPT's
    expect(classify("https://chatgpt.com/", { s: "chatgpt", m: "referral" }, "oppref")).toEqual({ channel: "Paid search", ai_source: "chatgpt" });
    expect(aiSourceOf("openai")).toBe("chatgpt");
  });

  it("then utm_medium (with its source), before any referrer", () => {
    expect(ch("https://www.google.com/", { s: "google", m: "cpc" })).toBe("Paid search");
    expect(ch("", { s: "facebook", m: "cpc" })).toBe("Paid social");
    expect(ch("", { s: "meta", m: "paid_social" })).toBe("Paid social");
    // Meta by its own name, as people tag their ads: social, like facebook and instagram (Meta AI stays an assistant)
    expect(ch("", { s: "meta", m: "cpc" })).toBe("Paid social");
    expect(ch("", { s: "meta" }, "fbclid")).toBe("Organic social");
    expect(classify("", { s: "meta_ai" }).ai_source).toBe("meta_ai");
    expect(ch("https://www.google.com/", { s: "chatgpt.com", m: "referral" })).toBe("AI assistants");
    expect(ch("", { s: "google", m: "organic" })).toBe("Organic search");
    expect(ch("", { s: "linkedin", m: "social" })).toBe("Organic social");
    expect(ch("https://mail.google.com/", { s: "weekly", m: "email" })).toBe("Email");
    expect(ch("https://partner.example/", { s: "partner", m: "referral" })).toBe("Referral");
    expect(ch("https://www.google.com/", { s: "google.com", m: "referral" })).toBe("Organic search");
    expect(ch("https://news.example/", { s: "dv360", m: "display" })).toBe("Display");
    expect(ch("https://blog.example/", { s: "awin", m: "affiliate" })).toBe("Affiliates");
    expect(ch("https://www.google.com/", { s: "x", m: "print" })).toBe("Other");
  });

  it("then the referrer lists: AI assistants, search, social, webmail, any other site; nothing at all is Direct", () => {
    expect(classify("https://chatgpt.com/")).toEqual({ channel: "AI assistants", ai_source: "chatgpt" });
    expect(classify("https://www.perplexity.ai/search")).toEqual({ channel: "AI assistants", ai_source: "perplexity" });
    expect(classify("", { s: "chatgpt.com" })).toEqual({ channel: "AI assistants", ai_source: "chatgpt" });
    expect(classify("https://claude.ai/chat/1").ai_source).toBe("claude");
    expect(classify("https://gemini.google.com/app").ai_source).toBe("gemini");
    expect(classify("https://copilot.microsoft.com/").ai_source).toBe("copilot");
    expect(ch("https://www.google.co.uk/")).toBe("Organic search");
    expect(ch("https://duckduckgo.com/")).toBe("Organic search");
    expect(ch("https://www.bing.com/search")).toBe("Organic search");
    expect(ch("https://t.co/abc")).toBe("Organic social");
    expect(ch("https://www.reddit.com/r/x")).toBe("Organic social");
    expect(ch("https://news.ycombinator.com/")).toBe("Organic social");
    expect(ch("https://mail.google.com/")).toBe("Email");
    expect(ch("", { s: "newsletter" })).toBe("Email");
    expect(ch("https://some-blog.example/post")).toBe("Referral");
    expect(ch("", { s: "qr-poster" })).toBe("Other");
    expect(ch("")).toBe("Direct");
    expect(ch("not a url")).toBe("Direct");
  });

  it("knows an AI assistant by host or source, and nothing else", () => {
    expect(aiSourceOf("www.chatgpt.com")).toBe("chatgpt");
    expect(aiSourceOf("chat.openai.com")).toBe("chatgpt");
    expect(aiSourceOf("google.com")).toBe("");
    expect(aiSourceOf("notclaude.ai.example")).toBe("");
  });

  it("reads an assistant from what a person says about where they heard of the site, and nothing from ordinary words", () => {
    expect(heardAi("Chat GPT told me")).toBe("chatgpt");
    expect(heardAi("a friend")).toBe("");
    expect(heardAi("Claude.ai")).toBe("claude");
    expect(heardAi("ChatGPT")).toBe("chatgpt");
    expect(heardAi("asked chat-gpt!")).toBe("chatgpt");
    expect(heardAi("GPT")).toBe("chatgpt");
    expect(heardAi("gpt-4o")).toBe("chatgpt");
    expect(heardAi("OpenAI's app")).toBe("chatgpt");
    expect(heardAi("Anthropic")).toBe("claude");
    expect(heardAi("PERPLEXITY.")).toBe("perplexity");
    expect(heardAi("google gemini")).toBe("gemini");
    expect(heardAi("Bard")).toBe("gemini");
    expect(heardAi("Bing Chat")).toBe("copilot");
    expect(heardAi("copilot")).toBe("copilot");
    expect(heardAi("chatgpt.com")).toBe("chatgpt");
    expect(heardAi("asked DeepSeek")).toBe("deepseek");
    expect(heardAi("Meta AI")).toBe("meta_ai");
    // Search engines and plain words are not assistants.
    for (const answer of ["I googled it", "google", "bing search", "Bing", "youtube", "you", "a podcast", "", "   ", "!!!", "a trip to Egypt"])
      expect(heardAi(answer), answer).toBe("");
  });
});
