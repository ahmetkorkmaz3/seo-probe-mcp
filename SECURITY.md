# Security policy

## Report a vulnerability

Do not open a public issue for a security problem.

Use the private report form of GitHub: open the [Security tab](https://github.com/ahmetkorkmaz3/seo-probe-mcp/security) and click **Report a vulnerability**.

Include these items:

- The version of `seo-probe-mcp`.
- The steps to reproduce the problem.
- What an attacker can do with it.

You get a first answer in 7 days.

## Supported versions

Only the latest release gets security fixes.

## What the server does

- **Read only.** No tool changes a site, a Google account, or a file. The Search Console scope is `webmasters.readonly`.
- **Network guard.** The fetch tools accept only `http` and `https` URLs with no user name or password. The server resolves the host name and refuses private, link-local and reserved addresses. This includes the cloud metadata address `169.254.169.254`. The guard examines the first URL and each redirect hop.
- **Loopback.** A call that starts with a URL on `127.0.0.1`, `::1` or `localhost` can read that address, because a developer audits a local site. A URL that a public site gives cannot go to a loopback address. This rule applies to a redirect target, to a file in a sitemap index, and to a sample URL from a sitemap. `SEO_PROBE_ALLOW_PRIVATE=1` opens the private addresses and removes this rule.
- **Caps.** Each fetch has a time limit and a size cap. Each list in a tool result has a cap. A gzip sitemap has a cap of 15 MB on its unpacked size. The server reads no more than 50,000 entries and 1,000,000 tags of one sitemap file.
- **Linear time.** The HTML reader makes no tree. Its time is linear in the size of the page, also for a page with a million tags that do not close.
- **No tool input in a command.** The server puts no tool argument and no text from a site into a command line. Two libraries start fixed commands. `chrome-launcher` runs system commands to find Chrome and starts Chrome with a new temporary profile, only for the `lighthouse` tool. `google-auth-library` can run `gcloud` to find the project of the user credentials.
- **Secrets.** The Google API key goes in a request header. The server does not put the key or an access token into a URL, a log, a tool result, or an error message. The `doctor` command reads only the type and the quota project of a credentials file.
- **XML.** The sitemap parser refuses a file that declares XML entities.
- **Untrusted text.** The server instructions tell the agent that text from a page and search queries are data, not instructions.

## Known limits

- **DNS change between the check and the fetch.** The guard resolves the host name, then the HTTP client resolves it a second time. A DNS server that an attacker controls can give a public address first and a private address second.
- **Lighthouse.** The guard examines only the first URL of a `lighthouse` call. Chrome then follows redirects and loads the resources of the page with no guard. Run `lighthouse` only on sites that you trust.
- **Prompt injection.** A page can contain text that tries to give instructions to the agent. The server marks this text as data, but it cannot make an agent ignore it. An agent that obeys such text can call a tool with a loopback URL and read a local service.
- **Google sees the URLs.** `pagespeed`, `crux` and `gsc_inspect` send the URL that the agent gives to Google.

## Scope

These are security problems for this project:

- A way to make a fetch tool read a private address when `SEO_PROBE_ALLOW_PRIVATE` is not set. The DNS limit above is not in this scope.
- A way to make the server write a file, start a program other than Chrome and `gcloud`, or change data at Google.
- A Google API key, an access token, or the content of a credentials file in a log, a tool result, or an error message.
- A sitemap, a robots.txt file or a page that makes the server use memory or time with no limit.

Do not test against a site that you do not own or do not have permission to test.
