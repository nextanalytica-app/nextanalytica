# Documentation style guide

## Purpose

This style guide explains our standards for anyone (person or agent) who writes the nextanalytica docs in `contents/docs`.

nextanalytica is read by agents as much as by people. Every page is also a `.md` file an agent reads on its own, so our docs have to be complete, concise, and exact. A page that says the product does something it doesn't is a bug.

Start with two assumptions about readers:

1. They're busy and have limited time.
2. They're not experts, and don't know what we know.

These are guidelines, not laws. Good judgement beats strict adherence, but the tests in `apps/web/test/docs.test.ts` enforce the ones marked **(tested)**.

## Guidelines

### Golden rule: assume almost nothing

You know more than your reader about what you're writing. That's why you're writing it. Call out the things that became second nature to you, and link to the page that explains them. Make it easy to finish the job, whether the reader is an expert or meeting nextanalytica today.

### Voice and tone

- **Talk to the reader.** "You", and the imperative for steps: "Paste the line into the `<head>`."
- **Present tense, active voice.** "Your agent reads the context first", not "the context will be read".
- **Plain words, short sentences.** About 12 to 18 words a sentence; paragraphs of 3 or 4 lines.
- **Say what we recommend.** "We recommend the token." Mark the preferred path "(Recommended)".
- **Light, never cute.** A dry line in an intro or a troubleshooting answer is fine. Reference pages stay flat.
- **No trivializing words:** never "simply", "just", "easy" or "easily" **(tested)**.

### Product words

Use one name per thing, everywhere:

| Write | Not |
| --- | --- |
| the tag | the pixel, the snippet, the script |
| project key | site key, token |
| agent key | API key (for our keys), personal token |
| your agent | your AI, the AI, the assistant **(tested)** |
| source | integration (for data we copy) |
| connector | integration (for tools agents act through) |
| skill, run, finding, insight | scout, job, alert |

Never the character `·` **(tested)**. Never an amount of money for nextanalytica: the free parts and what is free may be named, never a price.

### Grammar and mechanics

- **American English**: "color", "organize".
- **Sentence case** for titles and headings: "Add the tag", not "Add The Tag".
- **No Oxford comma**, as in the product's copy: "visits, pages and channels".
- **Numbers:** digits for anything you measure (**30 days**, **20** keys); bold the limits.
- **Capitalize acronyms** (URL, UTM, MCP) and link an unfamiliar one the first time.

### Formatting and structure

- **Every page:** front matter with `title` and a one-line `description` of 100 to 160 characters **(tested)**. The first sentence says what the subject is.
- **Search title:** `seoTitle` in the front matter is what Google and AI answers show; write the words people search ("Add an analytics MCP server to Codex"), 60 characters at most, unique **(tested)**. The page's own `title` stays short, for the sidebar and the H1.
- **Dates:** after committing docs, run `node scripts/docs-dates.mjs`; each page shows "Updated …" from git, and a test fails when `contents/docs/updated.json` falls behind **(tested)**.
- **Headings as questions.** When a section answers something, its heading is the question a reader would type: "Where does the tag go?", "Do I need a key?", "Why does my project say no data yet?". People scan for their question, and agents and AI search match a question to the section that answers it. Steps ("1. Sign up"), "Next steps" and reference entries stay as they are.
- **Troubleshooting headings** are the reader's question, or the exact message they saw, word for word.
- **Steps:** numbered, one action each, the UI's words in bold with `>` between menus: **Sources** > **Connect**.
- **Tables** for anything with three or more attributes.
- **Callouts** as blockquotes: `> **Note:**` for limits and edge cases, `> **Tip:**` for advice, `> **Warning:**` only for loss of data or access.
- **Nothing hidden:** no `<details>`, no tabs that hide text. The `.md` copy must hold everything **(tested)**.
- **End how-to pages with "Next steps"** or "What's next".

### Links

- **Relative links for the docs:** `/docs/tracking`, never `https://nextanalytica.app/docs/...` **(tested)**.
- **Every link must land:** a page that exists, and a `#fragment` that is a heading on it **(tested)**.
- **Always link** when you mention another page: "See [Agent keys and OAuth](/docs/model-context-protocol/agent-keys)."

### Code

- **One sentence before every block**, saying what it is or where it goes; give the file with `title="app/layout.tsx"`.
- **Real examples**, never foo or bar: `signup_completed`, `shop.example`, `A-10492`.
- **Never a real key.** Write `na_…` and `na_key_…` **(tested)**.
- Follow each language's own conventions in its code.

### Facts

- **Check the code before you write.** Error messages are quoted word for word from the code; limits, schedules and defaults come from the code.
- **Generate what can drift.** MCP tools, metrics, sources, the changelog and the built-in skills are generated from the code; write prose around them, not copies of them.
- **Mark what is cloud only.** A feature that exists only in nextanalytica Cloud carries one note on its own page, word for word: `> **Note:** Available in nextanalytica Cloud.` The generated pages add it from the code (`CLOUD_SOURCES`, and the lists in `apps/web/src/docs/gen/cloud.ts`); a hand-written page of such a feature is listed in `CLOUD_PAGES` there **(tested)**.
- **Only what works in production today.** A client we haven't tested says so; a source that isn't open has no page, unless its vendor is reviewing our access (`REVIEW_SOURCES` in `apps/web/src/lib/site.ts`): the reviewers read its page, which says it isn't open yet.
