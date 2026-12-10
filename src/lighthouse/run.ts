import { existsSync } from 'node:fs';
import type { Config } from '../config.js';
import { ToolError } from '../errors/tool-error.js';
import type { PsiCategory } from '../google/psi.js';

export interface LighthouseOptions {
  strategy: 'mobile' | 'desktop';
  categories: readonly PsiCategory[];
  locale: string | undefined;
}

export interface LighthouseRunner {
  /** Runs Lighthouse in a headless Chrome on this machine and gives the `lhr` object. */
  run(url: string, opts: LighthouseOptions): Promise<unknown>;
}

export type Execute = (url: string, opts: LighthouseOptions, config: Config) => Promise<unknown>;

export interface RunnerDeps {
  /** Does one run. A test supplies its own. */
  execute?: Execute;
}

/** Time limit for one run: Chrome start, page load and audits. */
const RUN_TIMEOUT_MS = 120_000;
/** One run uses the CPU of the machine. More runs at the same time give wrong lab metrics. */
const MAX_WAITING = 5;
const MAX_REASON = 300;

const reasonOf = (err: unknown): string =>
  (err instanceof Error ? err.message : String(err)).slice(0, MAX_REASON);

function chromeNotFound(detail: string): ToolError {
  return new ToolError({
    code: 'CHROME_NOT_FOUND',
    message: `The server found no Chrome to run Lighthouse. ${detail}`,
    likelyCause: 'Chrome or Chromium is not installed, or CHROME_PATH points to a file that does not exist.',
    nextActions: [
      'Ask the user to install Chrome, or to set CHROME_PATH to a Chrome or Chromium program.',
      'For a public URL, use the pagespeed tool. It needs no local Chrome.',
    ],
  });
}

function failed(message: string, cause: string, retryable = false): ToolError {
  return new ToolError({
    code: 'LIGHTHOUSE_FAILED',
    message,
    likelyCause: cause,
    retryable,
    nextActions: [
      retryable
        ? 'Do the call again after the other runs end.'
        : 'Make sure that the URL loads in a browser on this machine, then do the call again.',
    ],
  });
}

/** Starts Chrome, runs Lighthouse, stops Chrome. The imports are lazy because the libraries are large. */
const executeWithChrome: Execute = async (url, opts, config) => {
  const launcher = await import('chrome-launcher');
  let chromePath = config.chromePath;
  if (chromePath !== undefined && !existsSync(chromePath)) {
    throw chromeNotFound(`CHROME_PATH is "${chromePath}" and that file does not exist.`);
  }
  if (chromePath === undefined) {
    try {
      chromePath = launcher.getChromePath();
    } catch (err) {
      throw chromeNotFound(reasonOf(err));
    }
  }

  const { default: lighthouse, desktopConfig } = await import('lighthouse');
  let chrome: Awaited<ReturnType<typeof launcher.launch>>;
  try {
    chrome = await launcher.launch({
      chromePath,
      chromeFlags: ['--headless=new', ...config.chromeFlags],
      logLevel: 'silent',
    });
  } catch (err) {
    throw failed(
      `Chrome did not start. Detail: ${reasonOf(err)}`,
      'Chrome crashed at the start, or the sandbox of the system blocked it.',
    );
  }

  let timer: NodeJS.Timeout | undefined;
  try {
    const run = lighthouse(
      url,
      {
        port: chrome.port,
        output: 'json',
        // Lighthouse writes its log to stderr. stdout must stay free for the MCP channel.
        logLevel: 'error',
        onlyCategories: [...opts.categories],
        ...(opts.locale ? { locale: opts.locale as never } : {}),
      },
      opts.strategy === 'desktop' ? desktopConfig : undefined,
    );
    // When the time limit wins, the run rejects after Chrome stops. That rejection has no other listener.
    run.catch(() => undefined);
    const limit = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () =>
          reject(
            failed(
              `Lighthouse did not finish in ${RUN_TIMEOUT_MS / 1000} seconds.`,
              'The page loads very slowly or it never becomes idle.',
            ),
          ),
        RUN_TIMEOUT_MS,
      );
    });
    const result = await Promise.race([run, limit]);
    if (!result?.lhr) throw failed('Lighthouse gave no result.', 'The run stopped before the audits.');
    return result.lhr;
  } finally {
    clearTimeout(timer);
    try {
      await chrome.kill();
    } catch {
      // Chrome is gone already.
    }
  }
};

/**
 * Makes the Lighthouse runner. It does one run at a time, in the order of the calls. Chrome uses a
 * new temporary profile for each run, so the run does not see the cookies of the user.
 */
export function createLighthouseRunner(config: Config, deps: RunnerDeps = {}): LighthouseRunner {
  const execute = deps.execute ?? executeWithChrome;
  let tail: Promise<unknown> = Promise.resolve();
  let waiting = 0;
  return {
    run(url, opts) {
      if (waiting > MAX_WAITING) {
        return Promise.reject(
          failed(
            `${waiting} Lighthouse runs wait already. The server did not add one more.`,
            'There were too many lighthouse calls at the same time.',
            true,
          ),
        );
      }
      waiting += 1;
      const result = tail.then(async () => {
        try {
          return await execute(url, opts, config);
        } catch (err) {
          if (err instanceof ToolError) throw err;
          throw failed(
            `Lighthouse failed. Detail: ${reasonOf(err)}`,
            'Chrome could not load or audit the page.',
          );
        } finally {
          waiting -= 1;
        }
      });
      tail = result.catch(() => undefined);
      return result;
    },
  };
}
