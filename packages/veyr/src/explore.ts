/**
 * `veyr explore`: record a session a person clicks through. Veyr opens a
 * browser on the given address; closing the window ends the session.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Browser, BrowserType, Page } from '@playwright/test';
import { record, type RecordResult } from './record.js';

export interface ExploreOptions {
  cwd: string;
  /** Where the browser starts. */
  url: string;
  config?: string;
  base?: string | null;
  out?: string;
  /** The name the session gets in the page. */
  title?: string;
  /** For tests and scripts: no window, and `drive` plays the person. */
  headless?: boolean;
  drive?: (page: Page) => Promise<void>;
  log?: (line: string) => void;
}

/** The project's own Playwright: Veyr does not bring a browser of its own. */
function chromiumOf(cwd: string): BrowserType {
  const require = createRequire(path.join(cwd, 'package.json'));
  for (const name of ['@playwright/test', 'playwright', 'playwright-core']) {
    try {
      return (require(name) as { chromium: BrowserType }).chromium;
    } catch {
      /* try the next name */
    }
  }
  throw new Error(
    'veyr explore drives a browser with Playwright, and this project has none installed. Add it with: npm install --save-dev @playwright/test && npx playwright install chromium'
  );
}

export async function explore(options: ExploreOptions): Promise<RecordResult> {
  const log = options.log ?? ((line: string) => console.log(line));
  return record({
    cwd: options.cwd,
    config: options.config,
    base: options.base,
    out: options.out,
    log,
    drive: async (env) => {
      // The recorder runs in this process, so it reads the same variables a test run would get.
      for (const name of ['VEYR_COLLECTOR', 'VEYR_ROOT', 'VEYR_SOURCES']) {
        if (env[name] !== undefined) process.env[name] = env[name];
      }
      const chromium = chromiumOf(options.cwd);
      // Loaded here, after the variables are set: the recorder connects when it is created.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const loaded = require('./playwright/recorder.js') as typeof import('./playwright/recorder.js');
      const rec = loaded.recorder();
      let browser: Browser | null = null;
      try {
        browser = await chromium.launch({ headless: options.headless ?? false });
        const context = await browser.newContext(options.headless ? {} : { viewport: null });
        await rec.startExploring(options.title ?? `Exploring ${options.url}`);
        await rec.attach(context);
        const page = await context.newPage();
        const closed = new Promise<void>((resolve) => {
          context.on('close', () => resolve());
          browser?.on('disconnected', () => resolve());
          // Closing the last tab ends the session, as closing the window does.
          context.on('page', (opened) =>
            opened.on('close', () => {
              if (!context.pages().length) resolve();
            })
          );
          page.on('close', () => {
            if (!context.pages().length) resolve();
          });
        });
        rec.noteAction(`open ${new URL(options.url).pathname || '/'}`);
        await page.goto(options.url);
        if (options.drive) await options.drive(page);
        else {
          log('veyr: a browser is open. Use the application, then close the window to finish.');
          await closed;
        }
        await rec.stopExploring();
        return 0;
      } finally {
        await browser?.close().catch(() => undefined);
        await rec.provider.close().catch(() => undefined);
      }
    },
  });
}
