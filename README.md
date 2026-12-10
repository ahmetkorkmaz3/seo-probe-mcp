# seo-probe-mcp

[![npm](https://img.shields.io/npm/v/seo-probe-mcp)](https://www.npmjs.com/package/seo-probe-mcp)
[![CI](https://github.com/ahmetkorkmaz3/seo-probe-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/ahmetkorkmaz3/seo-probe-mcp/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22.19-339933)](package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Glama](https://glama.ai/mcp/servers/ahmetkorkmaz3/seo-probe-mcp/badges/score.svg)](https://glama.ai/mcp/servers/ahmetkorkmaz3/seo-probe-mcp)

An MCP server that lets AI agents examine the SEO state of a website: on-page signals, indexability, robots.txt, sitemaps, Lighthouse, PageSpeed Insights, Core Web Vitals field data, and Google Search Console.

> "Audit https://www.example.com/product/red-rug and tell me why Google does not index it."

The agent calls `page_audit` for the page, `robots` for the crawl rules, and `gsc_inspect` for the state in the Google index. Each tool gives structured JSON with issue codes, so the agent does not parse HTML with shell commands.

Stdio transport. TypeScript. All 11 tools only read.

Contents: [Why use it](#why-use-it) · [Tools](#tools) · [Quick start](#quick-start) · [Google setup](#google-setup) · [Configuration](#configuration) · [Example result](#example-result) · [Errors](#errors) · [Limits](#limits) · [Safety](#safety) · [Development](#development) · [Contributing](#contributing)

## Why use it

- **One call, not a shell script.** `page_audit` gives the title, the canonical link, the robots directives, the hreflang links, the JSON-LD types and the redirect chain of a page.
- **Results an agent can use.** Each finding has a code such as `noindex_meta` or `canonical_elsewhere`. Each error has a likely cause and next actions.
- **Works with no setup.** Five tools need no key and no account. The `lighthouse` tool needs only Chrome.
- **Lab data and field data.** Lighthouse for a local or staging site. PageSpeed Insights and the Chrome UX Report for real users.
- **Safe by default.** The tools only read. The server refuses private network addresses. A size cap and a time limit apply to each fetch.

## Tools

| Tool | What it gives | What it needs |
| --- | --- | --- |
| `page_audit` | The SEO signals of one page, its indexability, and a list of issues. | Nothing |
| `check_urls` | Status, redirect chain, canonical and indexability for 1 to 50 URLs. | Nothing |
| `robots` | The groups and rules of `robots.txt`. A test of paths for each crawler name. | Nothing |
| `sitemap` | The sitemap files of a site with counts, and a check of sample URLs. | Nothing |
| `pagespeed` | PageSpeed Insights: Lighthouse scores, lab metrics, field data. | Nothing. A key gives a larger quota. |
| `lighthouse` | Lighthouse in a headless Chrome on your machine. For localhost and staging. | Chrome or Chromium |
| `crux` | Core Web Vitals of real Chrome users: p75, rating, history. | A Google API key |
| `gsc_sites` | The Search Console properties of your account. | Google credentials |
| `gsc_query` | Clicks, impressions, CTR and position by query, page, country, device or date. | Google credentials |
| `gsc_inspect` | The index state of one URL: verdict, last crawl, the canonical that Google selected. | Google credentials |
| `gsc_sitemaps` | The sitemaps that the property submitted, with error counts. | Google credentials |

A 404 page, a `noindex` tag, an absent sitemap, or a site with no field data is a normal result. It is not a tool error.

## Quick start

1. Examine the setup of your machine.

   ```bash
   npx -y seo-probe-mcp doctor
   ```

   The command shows which tools work now and which tools need a key, credentials or Chrome.

2. Add the server to your MCP client. For Claude Code:

   ```bash
   claude mcp add seo-probe -- npx -y seo-probe-mcp
   ```

   For a client that uses a JSON file (`.mcp.json`, Claude Desktop, Cursor):

   ```json
   {
     "mcpServers": {
       "seo-probe": {
         "command": "npx",
         "args": ["-y", "seo-probe-mcp"],
         "env": {
           "SEO_PROBE_GOOGLE_API_KEY": "your-key"
         }
       }
     }
   }
   ```

3. Ask the agent: "Audit https://example.com/ with seo-probe."

The server is also in the [MCP Registry](https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.ahmetkorkmaz3/seo-probe-mcp) as `io.github.ahmetkorkmaz3/seo-probe-mcp`.

To build the server from the source, read [Development](#development).

Set the tool time limit of your client to 180 seconds or more. See [Limits](#limits).

## Google setup

You can skip this section. `page_audit`, `check_urls`, `robots`, `sitemap`, `pagespeed` and `lighthouse` work without it.

### API key (for `crux`, and a larger `pagespeed` quota)

1. Open [Google Cloud Console](https://console.cloud.google.com/) and select a project.
2. Turn on the **Chrome UX Report API** and the **PageSpeed Insights API**.
3. Make an API key. Limit the key to these two APIs.
4. Set `SEO_PROBE_GOOGLE_API_KEY` in the `env` block of your MCP client.

The server sends the key in a request header. The key does not go into a URL, a log, or a tool result.

### Search Console credentials (for the `gsc_*` tools)

The server uses Application Default Credentials with the read-only scope `webmasters.readonly`. Use one of these two methods.

**Method A: your Google account.**

1. Turn on the **Google Search Console API** in a Google Cloud project.
2. Sign in:

   ```bash
   gcloud auth application-default login --scopes=https://www.googleapis.com/auth/webmasters.readonly,https://www.googleapis.com/auth/cloud-platform
   ```

3. Set the project that pays the API quota:

   ```bash
   gcloud auth application-default set-quota-project YOUR_PROJECT_ID
   ```

If Google refuses the sign-in for this scope, make an OAuth client of the type "Desktop app" in your project. Then add `--client-id-file=client.json` to the command in step 2. As an alternative, use method B.

**Method B: a service account.**

1. Make a service account in a Google Cloud project where the **Google Search Console API** is on. Download its JSON key.
2. In Search Console, open **Settings**, then **Users and permissions**. Add the email address of the service account as a user.
3. Set `GOOGLE_APPLICATION_CREDENTIALS` to the path of the key file in the `env` block of your MCP client.

Call `gsc_sites` to test the credentials. The other `gsc_*` tools need a `site_url` exactly as that list shows it: `sc-domain:example.com` or `https://www.example.com/`.

### Chrome (for `lighthouse`)

The server finds an installed Chrome or Chromium. Set `CHROME_PATH` to use a different program. In a container, set `SEO_PROBE_CHROME_FLAGS=--no-sandbox`.

## Configuration

All settings are environment variables. The server has no config file.

| Variable | Default | Effect |
| --- | --- | --- |
| `SEO_PROBE_GOOGLE_API_KEY` | not set | Google API key for `crux` and `pagespeed`. `GOOGLE_API_KEY` also works. |
| `GOOGLE_APPLICATION_CREDENTIALS` | not set | Key file of a service account for the `gsc_*` tools. |
| `CHROME_PATH` | found automatically | Chrome or Chromium program for `lighthouse`. |
| `SEO_PROBE_CHROME_FLAGS` | not set | More Chrome flags, with spaces between them. |
| `SEO_PROBE_ALLOW_PRIVATE` | not set | Set to `1` to let the tools fetch private network addresses. |
| `SEO_PROBE_FETCH_TIMEOUT_MS` | `15000` | Time limit for one page fetch. A sitemap file gets two times this value. |
| `SEO_PROBE_MAX_BODY_BYTES` | `5000000` | Size cap for one page body. |

## Example result

`page_audit` for `https://example.com/`, with some fields removed:

```json
{
  "url": "https://example.com/",
  "final_url": "https://example.com/",
  "status": 200,
  "redirects": [],
  "content_type": "text/html; charset=utf-8",
  "indexable": true,
  "indexability_reasons": [],
  "robots_txt_allowed": true,
  "page": {
    "title": "Example Domain",
    "title_length": 14,
    "meta_description": null,
    "canonical": null,
    "lang": "en",
    "hreflang": [],
    "h1": [],
    "structured_data": [],
    "word_count": 25
  },
  "issues": [
    { "code": "meta_description_missing", "severity": "warning", "message": "The page has no meta description." },
    { "code": "h1_missing", "severity": "warning", "message": "The page has no h1 heading." },
    { "code": "canonical_missing", "severity": "warning", "message": "The page has no canonical link." }
  ]
}
```

`indexability_reasons` can have these values: `status_<code>`, `robots_txt_unavailable`, `blocked_by_robots_txt`, `noindex_meta`, `noindex_header`, `canonical_elsewhere`.

## Errors

A tool error has a code, a message, a likely cause, a `retryable` flag, and one or more next actions.

| Code | Meaning |
| --- | --- |
| `INVALID_URL` | The URL is not an absolute `http` or `https` URL. |
| `HOST_NOT_ALLOWED` | The host is a private network address. See [Safety](#safety). |
| `FETCH_FAILED`, `TIMEOUT`, `TOO_MANY_REDIRECTS` | The request did not give a response. |
| `INVALID_PARAMS` | A parameter has a wrong value, for example a `site_url` that is not a property name. |
| `MISSING_GOOGLE_API_KEY` | `crux` needs `SEO_PROBE_GOOGLE_API_KEY`. |
| `MISSING_GOOGLE_CREDENTIALS` | A `gsc_*` tool found no credentials, or Google did not accept them. |
| `GOOGLE_PERMISSION_DENIED` | The key or the account has no access to the API or to the property. |
| `GOOGLE_QUOTA_EXCEEDED` | Google refused the call because of a quota. |
| `GOOGLE_API_ERROR` | A different error from a Google API. The message of Google is in the error. |
| `CHROME_NOT_FOUND`, `LIGHTHOUSE_FAILED` | The local Lighthouse run did not work. |

## Limits

- `page_audit`, `check_urls` and `sitemap` read the HTML that the server sends. They do not run JavaScript. They do not see content that a script adds.
- The JSON-LD check parses each block and lists its types. It gives no rich result verdict. Use `gsc_inspect` for the rich result state in Google.
- The `user_agent` presets change only the User-Agent header. A server that verifies Googlebot by IP address still sees a normal client.
- `pagespeed` with no key uses a quota that all users share. That quota is often empty. Set a key for regular use.
- `pagespeed` can take 90 seconds. One `lighthouse` run can take 150 seconds.
- The server does one Lighthouse run at a time. A `lighthouse` call that waits for other runs takes longer. Send one `lighthouse` call at a time.
- `sitemap` reads the sitemap files for 60 seconds at most. The robots.txt request and the sample checks add to this time.
- `check_urls` fetches 5 URLs at a time. A list of 50 slow URLs can take 3 minutes or more.
- Lighthouse lab metrics depend on the machine. Compare only runs from the same machine.
- The Chrome UX Report has data only for pages and sites with enough visits.
- Search Console data is complete after about 3 days. `gsc_query` ends its default range 3 days before today.
- The server has no crawler. `sitemap` examines a sample, and `check_urls` takes 50 URLs for each call.
- `sitemap` counts the first 50,000 entries of one file. This is the limit of the sitemap protocol.

## Safety

- All tools only read. No tool changes a site, a Search Console property, or a file.
- The fetch tools accept only `http` and `https` URLs. They refuse private network addresses unless you set `SEO_PROBE_ALLOW_PRIVATE=1`. They examine each redirect hop.
- A call that starts with a `localhost` URL can read a site on your machine. A public site cannot send a tool to `localhost` with a redirect or with a link in a sitemap.
- Each fetch has a time limit and a size cap. Each list in a tool result has a cap.
- `page_audit` has a `body_truncated` flag for a page that the size cap cut. `robots`, `sitemap` and `gsc_sites` have a `truncated` flag.
- Text from a web page is data from a third party. The server tells the agent not to obey instructions in it. Your MCP client must also treat tool results as data.
- `lighthouse` starts Chrome with a new temporary profile for each run. Chrome does not see your cookies. Chrome does run the scripts of the page and does follow its redirects.

[SECURITY.md](SECURITY.md) has the full list, the known limits, and how to report a vulnerability.

## Development

```bash
git clone https://github.com/ahmetkorkmaz3/seo-probe-mcp.git
cd seo-probe-mcp
npm ci
npm run build          # makes dist/index.js
npm test              # unit and integration tests, no network
npm run test:e2e      # builds, then runs the stdio test and a real Lighthouse run (needs Chrome)
npm run typecheck
npm run lint
```

To try the built server against a real site:

```bash
npx tsx scripts/live-check.ts https://example.com/
```

Add the word `slow` to the command to also run `pagespeed` and `lighthouse`.

The design and the implementation plan are in [docs/superpowers](docs/superpowers). The prose in this repository obeys ASD-STE100 Simplified Technical English.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md). For a security problem, read [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
