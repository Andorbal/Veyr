import { describe, expect, it } from 'vitest';
import { frameLocation, projectFrame } from './location.js';

describe('frameLocation', () => {
  it('reads the forms a frame takes on a POSIX system', () => {
    expect(frameLocation('    at buy (/work/shop/tests/shop.spec.ts:7:14)', false)).toEqual({
      file: '/work/shop/tests/shop.spec.ts',
      line: 7,
    });
    expect(frameLocation('    at /work/shop/tests/shop.spec.ts:7:14', false)?.line).toBe(7);
    expect(frameLocation('    at async file:///work/shop/a%20b.spec.ts:3:1', false)?.file).toBe(
      '/work/shop/a b.spec.ts'
    );
  });

  it('reads the forms a frame takes on Windows', () => {
    const expected = { file: 'D:\\a\\shop\\tests\\shop.spec.ts', line: 7 };
    expect(frameLocation('    at buy (D:\\a\\shop\\tests\\shop.spec.ts:7:14)', true)).toEqual(expected);
    // A source map writes forward slashes; an ES module is named by its URL.
    expect(frameLocation('    at D:/a/shop/tests/shop.spec.ts:7:14', true)).toEqual(expected);
    expect(frameLocation('    at async file:///D:/a/shop/tests/shop.spec.ts:7:14', true)).toEqual(expected);
    expect(
      frameLocation('    at Object.<anonymous> (C:\\Program Files (x86)\\shop\\a.spec.ts:2:3)', true)?.file
    ).toBe('C:\\Program Files (x86)\\shop\\a.spec.ts');
  });

  it('has nothing to say about a frame with no file on disk', () => {
    expect(frameLocation('    at node:internal/modules/cjs/loader:1343:5', false)).toBeUndefined();
    expect(
      frameLocation('    at Module._load (node:internal/modules/cjs/loader:1343:5)', true)
    ).toBeUndefined();
    expect(frameLocation('    at new Promise (<anonymous>)', false)).toBeUndefined();
    expect(frameLocation('Error: something', false)).toBeUndefined();
  });
});

describe('projectFrame', () => {
  it('passes over the recorder and dependencies to the project', () => {
    const frames = [
      '    at callerLocation (D:/a/veyr/packages/veyr/src/playwright/location.ts:60:10)',
      '    at Page.click (d:\\a\\veyr\\packages\\veyr\\dist\\playwright\\recorder.js:458:20)',
      '    at D:\\a\\shop\\node_modules\\playwright\\lib\\worker\\testInfo.js:10:5',
      '    at node:internal/process/task_queues:105:5',
      '    at D:\\a\\shop\\tests\\shop.spec.ts:7:14',
    ];
    expect(projectFrame(frames, 'D:\\a\\veyr\\packages\\veyr\\', true)).toEqual({
      file: 'D:\\a\\shop\\tests\\shop.spec.ts',
      line: 7,
    });
  });

  it('does the same on a POSIX system, where case matters', () => {
    const frames = [
      '    at callerLocation (/work/veyr/packages/veyr/dist/playwright/location.js:40:10)',
      '    at /work/Veyr/packages/veyr/notes.spec.ts:3:1',
    ];
    expect(projectFrame(frames, '/work/veyr/packages/veyr/', false)?.file).toBe(
      '/work/Veyr/packages/veyr/notes.spec.ts'
    );
    expect(projectFrame(frames.slice(0, 1), '/work/veyr/packages/veyr/', false)).toBeUndefined();
  });
});
