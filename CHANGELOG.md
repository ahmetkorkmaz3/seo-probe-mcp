# Changelog

All notable changes to this project are in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The project uses [Semantic Versioning](https://semver.org/).

## [0.1.1] - 2026-12-25

### Changed

- `lighthouse` is now 13.9.1. When a firewall or a rate limit blocks the page (HTTP 403 or 429), the error message now gives that cause. Scores can differ a little from 13.8.0.
- `google-auth-library` is now 11.4.1. It has fixes for how the library loads credentials and selects endpoints.
- `@modelcontextprotocol/server` is now 2.6.0.
- The README tells you to install the server with `npx`.

## [0.1.0] - 2026-12-10

### Added

- Eleven tools that only read: `page_audit`, `check_urls`, `robots`, `sitemap`, `pagespeed`, `lighthouse`, `crux`, `gsc_sites`, `gsc_query`, `gsc_inspect`, `gsc_sitemaps`.
- A network guard that refuses private addresses on each redirect hop.
- The `doctor` command.
- The npm package `seo-probe-mcp` and the `server.json` file for the MCP Registry.

[0.1.1]: https://github.com/ahmetkorkmaz3/seo-probe-mcp/releases/tag/v0.1.1
[0.1.0]: https://github.com/ahmetkorkmaz3/seo-probe-mcp/releases/tag/v0.1.0
