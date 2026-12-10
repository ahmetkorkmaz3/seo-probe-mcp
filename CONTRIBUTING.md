# Contributing to seo-probe-mcp

Thank you for your help. This file tells you how to report a problem and how to send a change.

## Report a problem

1. Search the [open issues](https://github.com/ahmetkorkmaz3/seo-probe-mcp/issues) first.
2. Open a new issue with the bug template.
3. Give the output of `npx -y seo-probe-mcp doctor`, the tool name, the arguments, and the result.

Do not put an API key, an access token, or real Search Console data in an issue. Use `example.com` URLs.

For a security problem, do not open an issue. Read [SECURITY.md](SECURITY.md).

## Send a change

1. Open an issue before a large change, a new tool, or a change to an output schema.
2. Fork the repository and make a branch.
3. Write the test first and see it fail.
4. Make the change.
5. Run these commands. All of them must pass.

   ```bash
   npm test
   npm run typecheck
   npm run lint
   ```

6. Open a pull request. Tell what the change does and why.

## Rules

- All tools only read. Do not add a tool that writes to a site, a Google account, or a file.
- Each fetch goes through `src/net/guard.ts` and has a time limit and a size cap. Do not loosen a guard or a cap to make a test pass.
- Never write to stdout in `src/`. Stdout is the MCP channel.
- Tests do not use the network. Use `startSite` from `test/helpers/site.ts`.
- Pin exact versions in `package.json`.
- Write prose in ASD-STE100 Simplified Technical English: active voice, short sentences, no contractions.

[CLAUDE.md](CLAUDE.md) and the [design spec](docs/superpowers/specs/2026-12-10-seo-probe-design.md) give the full rules.
