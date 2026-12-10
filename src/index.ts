#!/usr/bin/env node
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createDeps } from './app.js';
import { parseCli } from './cli/args.js';
import { runDoctor } from './cli/doctor.js';
import { loadConfig } from './config.js';
import { createServer } from './server.js';
import { VERSION } from './version.js';

const USAGE = `seo-probe-mcp ${VERSION}

An MCP server that examines the SEO state of web pages. All tools only read.

Usage:
  seo-probe-mcp            Start the MCP server on stdio.
  seo-probe-mcp doctor     Show which credentials and which Chrome the server finds.
  seo-probe-mcp --version  Print the version.
  seo-probe-mcp --help     Print this text.

Environment variables:
  SEO_PROBE_GOOGLE_API_KEY        Google API key for the crux tool. It also gives pagespeed a larger quota.
  GOOGLE_APPLICATION_CREDENTIALS  Key file of a service account for the Search Console tools.
                                  With no file, the server uses the gcloud Application Default Credentials.
  CHROME_PATH                     Chrome or Chromium program for the lighthouse tool.
  SEO_PROBE_CHROME_FLAGS          More Chrome flags, with spaces between them. Example: --no-sandbox
  SEO_PROBE_ALLOW_PRIVATE         Set to 1 to let the tools fetch private network addresses.
  SEO_PROBE_FETCH_TIMEOUT_MS      Time limit for one page fetch. Default: 15000.
  SEO_PROBE_MAX_BODY_BYTES        Size cap for one page body. Default: 5000000.
`;

// Stdout is the MCP channel. Each CLI line goes to stderr.
const log = (line: string): void => {
  process.stderr.write(`${line}\n`);
};

async function main(): Promise<void> {
  const command = parseCli(process.argv.slice(2));
  switch (command.kind) {
    case 'help':
      process.stderr.write(USAGE);
      return;
    case 'version':
      log(VERSION);
      return;
    case 'doctor':
      process.exitCode = await runDoctor(process.env, log);
      return;
    case 'unknown':
      log(`seo-probe-mcp does not know the argument "${command.argument}".\n`);
      process.stderr.write(USAGE);
      process.exitCode = 2;
      return;
    case 'serve': {
      const deps = createDeps(loadConfig(process.env));
      serveStdio(() => createServer(deps), {
        onerror: (err) => log(`seo-probe-mcp transport error: ${err.message}`),
      });
    }
  }
}

main().catch((err: unknown) => {
  log(`seo-probe-mcp failed to start: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
