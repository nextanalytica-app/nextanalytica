# @nextanalytica/wizard

Sets up [nextanalytica](https://nextanalytica.app) in a JavaScript app with one command. Run it in the app's folder:

```sh
npx -y @nextanalytica/wizard@latest
```

It does four things, in order:

1. Opens your browser to sign in to nextanalytica. A new email gets an account.
2. Makes a project named after your app, or lets you pick one you already have.
3. Finds the framework (Next.js, React, Remix and React Router, Vue, Nuxt, SvelteKit, Astro, Gatsby) and the package
   manager (from the lockfile), shows the change to one file, and on a yes writes it and installs `@nextanalytica/tag`.
   When a file doesn't look as expected it says what to add by hand instead.
4. Connects the agents it finds on your computer to the nextanalytica MCP server, asking before each: Claude Code,
   Codex and VS Code by their own command, Cursor by `~/.cursor/mcp.json`. For any other agent it prints the address
   to add.

Then it says what to ask your agent first.

The sign-in is kept in memory only and ended as soon as the wizard has your project's token. No key is written to
your agent's settings: each agent signs in by itself.

- `--yes` applies the change and connects the agents without asking
- `--no-install` changes the file only
- `--dir <path>` runs on another folder
- `--mcp <url>` signs in to another nextanalytica server (a self-host's)

## No browser on this computer?

Open the address the wizard prints on another computer. After **Allow**, that browser lands on a page that can't
load: copy the page's address (it starts with `http://127.0.0.1`) and paste it into the terminal.

## With a project token

Already have a project? Pass its token (in nextanalytica, under Tracking) and the wizard only adds the tag: no
sign-in, and no agent is connected.

```sh
npx -y @nextanalytica/wizard@latest na_…
```

## Check the key

Prove the key works from the terminal. This changes no file and needs no `package.json`:

```sh
npx -y @nextanalytica/wizard@latest check na_…
```

It exits 0 when nextanalytica knows the key and 1 when it doesn't (or can't be reached).
