/**
 * Wraps a project's own copy of @playwright/test so that, while Veyr is
 * recording, every test reports itself as a scenario and its steps as steps.
 * register.ts sends a project's `import … from '@playwright/test'` here.
 */
import type { APIRequestContext, BrowserContext, TestInfo } from '@playwright/test';
import { callerLocation, recorder, type Location } from './recorder.js';

type Step = (
  title: string,
  body: (...args: unknown[]) => unknown,
  options?: { location?: unknown }
) => Promise<unknown>;

interface TestLike {
  step: Step;
  extend: (...args: unknown[]) => TestLike;
  __veyr?: boolean;
}

interface PlaywrightModule {
  test: TestLike;
  mergeTests?: (...tests: TestLike[]) => TestLike;
  [name: string]: unknown;
}

const wrapped = new WeakMap<object, PlaywrightModule>();

/**
 * Teach one `test` object to report its steps. `extend` returns a new object
 * with its own `step`, so the result of `extend` is patched too.
 */
function patchTest(test: TestLike): TestLike {
  if (test.__veyr) return test;
  test.__veyr = true;
  const step = test.step;
  const patched: Step = function (this: unknown, title, body, options) {
    const given = options?.location as Location | undefined;
    const location = given?.file ? given : callerLocation();
    return step.call(
      this,
      title,
      (...args: unknown[]) => recorder().asStep(title, location, async () => body(...args)),
      options?.location
        ? options
        : { ...options, location: location ? { ...location, column: 0 } : undefined }
    );
  };
  test.step = Object.assign(patched, step);
  const extend = test.extend;
  test.extend = function (this: unknown, ...args: unknown[]): TestLike {
    return patchTest(extend.apply(this, args));
  };
  return test;
}

export function wrap(real: PlaywrightModule): PlaywrightModule {
  const known = wrapped.get(real);
  if (known) return known;
  if (!process.env.VEYR_COLLECTOR || typeof real.test?.extend !== 'function') return real;

  const test = patchTest(
    real.test.extend({
      // Every test is a scenario.
      _veyrScenario: [
        // Playwright reads a fixture's dependencies from this destructuring pattern.
        // eslint-disable-next-line no-empty-pattern
        async ({}, use: () => Promise<void>, testInfo: TestInfo) => {
          const rec = recorder();
          await rec.startScenario(testInfo);
          try {
            await use();
          } finally {
            await rec.endScenario(testInfo);
          }
        },
        { auto: true },
      ],
      // A browser context is recorded from the moment a test asks for one.
      context: async (
        { context }: { context: BrowserContext },
        use: (context: BrowserContext) => Promise<void>
      ) => {
        await recorder().attach(context);
        await use(context);
      },
      request: async (
        { request }: { request: APIRequestContext },
        use: (request: APIRequestContext) => Promise<void>
      ) => {
        recorder().patchApi(request);
        await use(request);
      },
    })
  );
  const mergeTests = real.mergeTests;
  const result: PlaywrightModule = {
    ...real,
    test,
    ...(mergeTests ? { mergeTests: (...tests: TestLike[]) => patchTest(mergeTests(...tests)) } : {}),
  };
  wrapped.set(real, result);
  return result;
}
