import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildRelease, formatSizes } from '../../../scripts/release.mjs';
import { createSandbox } from '../../helpers/gitFixtures';

describe('scripts/release.mjs', () => {
  it('copies main.js, manifest.json and styles.css into release/multi-git, replaces an older release and reports the sizes', () => {
    const sandbox = createSandbox('mgit-release-');
    const root = sandbox.path('project');
    mkdirSync(join(root, 'release', 'multi-git'), { recursive: true });
    writeFileSync(join(root, 'release', 'multi-git', 'stale.txt'), 'old');
    writeFileSync(join(root, 'main.js'), 'x'.repeat(2048));
    writeFileSync(join(root, 'manifest.json'), '{}');
    writeFileSync(join(root, 'styles.css'), 'y'.repeat(10));
    writeFileSync(join(root, 'versions.json'), '{}');

    const { targetDir, sizes } = buildRelease({ rootDir: root });

    expect(targetDir).toBe(join(root, 'release', 'multi-git'));
    expect(readdirSync(targetDir).sort()).toEqual(['main.js', 'manifest.json', 'styles.css']);
    expect(existsSync(join(targetDir, 'stale.txt'))).toBe(false);
    expect(readFileSync(join(targetDir, 'styles.css'), 'utf8')).toBe('y'.repeat(10));
    expect(sizes).toEqual([
      { file: 'main.js', bytes: 2048 },
      { file: 'manifest.json', bytes: 2 },
      { file: 'styles.css', bytes: 10 },
    ]);
    expect(formatSizes(sizes)[0]).toBe('main.js        2.0 KB (2048 bytes)');
  });

  it('refuses to make a release when the build output is missing', () => {
    const sandbox = createSandbox('mgit-release-');
    const root = sandbox.path('project');
    mkdirSync(root);
    writeFileSync(join(root, 'manifest.json'), '{}');

    expect(() => buildRelease({ rootDir: root })).toThrow(/main\.js, styles\.css not found/);
  });
});
