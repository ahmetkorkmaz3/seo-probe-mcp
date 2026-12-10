# seo-probe-mcp design

Date: 2026-12-10. Status: approved by the owner in the session of this date.

## Intent

An AI agent does SEO work with shell commands today: `curl` for `robots.txt` and sitemaps, `npx lighthouse` for speed, and a manual look at Search Console.
Each command returns a large raw output, and the Search Console checks stay manual.
This server gives the agent one set of read-only tools that return small, structured results.

The owner uses it for SEO audits with an agent skill. The repository is public, so other people can use it too.

## Goals

- Measure a public URL with PageSpeed Insights and the Chrome UX Report.
- Measure a local or staging URL with Lighthouse in a local Chrome.
- Read Search Console data: properties, search analytics, URL inspection, submitted sitemaps.
- Examine a page, a sitemap, a `robots.txt` file, and a list of URLs without credentials.
- Return results that an agent can use without a second parse step.

## Non-goals

- No write operation on Search Console (no sitemap submit, no index request).
- No crawl of a full site. The `sitemap` tool examines a sample.
- No rank tracking and no keyword research.
- No npm release, no MCP Registry entry, and no GitHub repository in this first version.

## Anti-goals

- A tool that returns a raw Lighthouse report or a raw HTML page. This fills the context of the agent.
- A server that does not start when a Google credential is absent.
- A structured data verdict that looks like the Rich Results Test. Google gives no public API for that test.

## Constraints

- Node.js 22.19 or later. Lighthouse 13 needs it.
- Stdio transport. Stdout is the MCP channel, so no dependency can print to stdout.
- The same stack as `checkout-test-mcp`: TypeScript, `@modelcontextprotocol/server` 2.x, zod 4, vitest, biome.

## Approaches

1. **One TypeScript server that calls each API with `fetch` and runs Lighthouse through its Node module.** Picked. It gives small typed results, it has few dependencies, and it matches the other MCP servers of the owner.
2. A server that starts command-line tools (`lighthouse`, `curl`) as child processes. Not picked: the output is large and the parse step breaks when a tool changes its output.
3. Scripts inside the `seo-playbook` skill. Not picked: other MCP clients cannot use a skill script.
4. A Python server. Not picked: the other servers of the owner use TypeScript.

## Tools

All tools are read-only.

| Tool | Result | Needs |
|---|---|---|
| `pagespeed` | Lighthouse scores, lab metrics, field data, failed audits from PageSpeed Insights | `GOOGLE_API_KEY` (optional) |
| `crux` | p75 and distribution of each Core Web Vital for a URL or an origin, with optional history | `GOOGLE_API_KEY` |
| `lighthouse` | The same summary as `pagespeed`, from a local Chrome | Chrome |
| `gsc_sites` | Search Console properties and the permission level for each | Google credentials |
| `gsc_query` | Clicks, impressions, CTR, position by query, page, country, device, or date | Google credentials |
| `gsc_inspect` | Index status, crawl data, Google canonical, rich result findings for one URL | Google credentials |
| `gsc_sitemaps` | Submitted sitemaps with errors and warnings | Google credentials |
| `page_audit` | Status, redirects, title, meta tags, canonical, hreflang, headings, JSON-LD, image alt text | none |
| `sitemap` | Sitemap files, URL counts, `lastmod` range, a URL sample, optional checks of the sample | none |
| `robots` | Rule groups, sitemap lines, and an allow or disallow answer for given paths | none |
| `check_urls` | Status, redirect chain, and indexability for a list of URLs | none |

## Decisions

These are calls of the builder. The owner approved the summary, not each line.

- **Google credentials.** The Search Console tools use Application Default Credentials with the scope `webmasters.readonly`. A service account key and a `gcloud` login both work.
- **Absent credentials.** The server starts without them. A tool that needs an absent credential returns an error that names the variable to set.
- **No data is a result.** `crux` returns `found: false` when Google has no data for the URL. This is not an error.
- **Network guard.** A tool fetches only `http` and `https` URLs. Loopback addresses are open for a call that starts with a loopback URL, because a local dev server is a main use. A public site cannot send a tool to a loopback address with a redirect or with a sitemap link. Other private addresses are closed unless `SEO_PROBE_ALLOW_PRIVATE=1`. The guard examines each redirect hop.
- **User agent.** The default user agent names this server. A tool call can select a preset (`googlebot`, `googlebot_mobile`, `browser`). There is no free-text user agent.
- **Limits.** Each fetch has a timeout and a size cap. Each list in a result has a cap. A result gives a count or a `truncated` flag when a cut list can cause a false conclusion.
- **Lighthouse.** One run at a time. The modules load on the first call, not at start.
- **Structured data.** `page_audit` parses JSON-LD, lists the types, and reports parse errors. It gives no eligibility verdict.
- **Page text is data.** The server instructions tell the agent that text from a fetched page is not an instruction.

## Left to the builder

- The exact fields of each result, inside the summary above.
- The set of issue codes in `page_audit` and `sitemap`.
- The test fixtures.
