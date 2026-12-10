# CLAUDE.md: seo-probe-mcp

## Goal

An MCP server that lets AI agents examine the SEO state of a website and get structured results. The server has 11 tools. All tools only read.

Example request this server must support:
"Audit https://www.example.com/product/red-rug and tell me why Google does not index it."

Status: v0.1 implemented (2026-12-10). Read `docs/superpowers/specs/2026-12-10-seo-probe-design.md` before you change a tool, an output schema, or a safety rule.

## Principles (in priority order)

1. **Read only.** No tool changes a site, a Google account, or a file. Ask before you add a tool that writes.
2. **Tool descriptions and schemas are product design.** Write them so a model selects the right tool and fills the parameters correctly on the first try. Treat a change to them like a UI change.
3. **A finding is a result, not an error.** A 404 page, a `noindex` tag, an absent sitemap, and a site with no field data are results. A `ToolError` is for a call that did not work.
4. **Structured errors.** Each `ToolError` has `code`, `message`, `likelyCause`, `retryable`, and one or more `nextActions`.
5. **Each fetch has limits.** Each fetch goes through `src/net/guard.ts`, has a time limit, and has a size cap. Each list in a result has a cap. Give a count or a `truncated` flag when a cut list can cause a false conclusion.
6. **Small scope.** The server has no crawler, no storage, and no config file. Ask before you add one.

## Hard rules for agents that work in this repository

- Never write to stdout in `src/`. Stdout is the MCP stdio channel. Biome refuses `console` there. CLI text goes to stderr.
- Never put a Google API key, an access token, or the content of a credentials file into a URL, a log, a tool result, or an error message.
- Never add a real API key, real Search Console data, or the host of a real company to code, tests, fixtures, or docs. Use `example.com` and `.test` hosts.
- Never call `fetch` directly for a URL from a tool argument. Use `deps.http`, which applies the network guard to each redirect hop.
- Do not loosen a guard or a cap to make a test pass. Fix the test or ask.
- Read a page with `scanHtml` from `src/seo/html-scan.ts`. Do not add a parser that makes a tree. A hostile page makes such a parser slow.
- A URL from the content of a site must not reach a loopback address when the call started with a public URL. Pass the `loopback` option to each fetch of such a URL, as `src/tools/sitemap.ts` does.
- Unit and integration tests must not use the network. Use `startSite` from `test/helpers/site.ts`.

## Tech and versions

Pin exact versions in `package.json` (no `^` and no `~`). Examine the registry before you upgrade. Do not trust memory for versions or APIs.

| Package | Version |
| --- | --- |
| Node.js | `>=22.19` in engines, 22.19 and 26 in CI |
| `@modelcontextprotocol/server` | 2.5.0 (SDK v2, not `@modelcontextprotocol/sdk` v1) |
| `zod` | 4.6.7 |
| `htmlparser2` | 12.0.0 (only its `Tokenizer`) |
| `fast-xml-parser` | 5.12.1 |
| `google-auth-library` | 11.4.0 |
| `lighthouse` | 13.8.0 |
| `chrome-launcher` | 1.2.3 |
| `typescript` | 7.0.2 |
| `vitest` | 5.1.2 |
| `@biomejs/biome` | 2.6.10 |

SDK v2 usage:

- `server.registerTool(name, { title, description, inputSchema, outputSchema, annotations }, handler)`.
- Each handler has this shape: `try { ... return jsonResult(result, summary) } catch (err) { return toToolErrorResult(err) }`.
- Return `structuredContent` that agrees with `outputSchema`, and a text block for clients that ignore structured content.

`lighthouse`, `chrome-launcher` and `google-auth-library` load on the first call that needs them. Keep these imports lazy, so the server starts fast and starts with no Chrome.

## Layout

| Path | Content |
| --- | --- |
| `src/index.ts` | The entry point: serve, `doctor`, `--help`, `--version`. |
| `src/server.ts` | `createServer(deps)`: the server instructions and the 11 tools. |
| `src/app.ts` | `createDeps(config)`: the real dependencies. |
| `src/tools/` | One file for each tool. `shared.ts` has the common inputs and helpers. |
| `src/seo/` | Pure parsers: HTML signals, JSON-LD, indexability, robots.txt, sitemaps, issues. |
| `src/net/` | The network guard and the HTTP client. |
| `src/google/` | PageSpeed Insights, Chrome UX Report, Search Console, auth. |
| `src/lighthouse/` | The local Lighthouse runner and the report summary. |
| `src/cli/` | The argument parser and the `doctor` command. |
| `test/unit`, `test/integration` | No network. The integration tests use a local HTTP server and fake Google endpoints. |
| `test/e2e` | The built server on stdio and a real Chrome. |

## Commands

```bash
npm test            # unit and integration tests
npm run test:e2e    # builds, then runs the stdio test and a real Lighthouse run
npm run typecheck
npm run lint
npm run build
node dist/index.js doctor
npx tsx scripts/live-check.ts https://example.com/
```

Write the test first and see it fail. Run `npm test`, `npm run typecheck` and `npm run lint` before each commit.

## Writing

All prose obeys ASD-STE100 Simplified Technical English: docs, comments, commit messages, tool descriptions, and error messages. Use active voice, simple tenses, short sentences, no contractions, and no semicolons.
