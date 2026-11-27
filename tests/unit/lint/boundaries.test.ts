import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

import { boundaryConfigs } from '../../../scripts/lib/eslint-boundaries.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** Lints `code` as if it were the file `relativePath`, with only the parser and the boundary rules. */
async function boundaryMessages(relativePath: string, code: string): Promise<string[]> {
  const eslint = new ESLint({
    cwd: ROOT,
    overrideConfigFile: true,
    overrideConfig: [{ files: ['**/*.ts'], languageOptions: { parser: tseslint.parser } }, ...boundaryConfigs],
  });
  const [result] = await eslint.lintText(code, { filePath: join(ROOT, relativePath) });
  return (result?.messages ?? []).map((message) => `${message.ruleId ?? 'parse'}: ${message.message}`);
}

const CORE_FILE = 'src/core/services/Probe.ts';
const UI_FILE = 'src/ui/sidebar/Probe.ts';

describe('architecture boundaries (ESLint)', () => {
  describe('src/core', () => {
    it.each([
      ['a runtime value from obsidian', "import { Notice } from 'obsidian';\nexport const n = Notice;\n"],
      ['a default import from obsidian', "import obsidian from 'obsidian';\nexport const o = obsidian;\n"],
      ['a value mixed with a type from obsidian', "import { Plugin, type App } from 'obsidian';\nexport type A = App;\nexport const p = Plugin;\n"],
      ['a value re-exported from obsidian', "export { Notice } from 'obsidian';\n"],
      ['src/ui', "import { STRINGS } from '../../ui/strings';\nexport const s = STRINGS;\n"],
      ['a type from src/ui', "import type { Strings } from '../../ui/strings';\nexport type S = Strings;\n"],
      ['a deeper src/ui path', "import { MultiGitView } from '../ui/sidebar/MultiGitView';\nexport const v = MultiGitView;\n"],
      ['src/settings', "import { SettingsTab } from '../../settings/SettingsTab';\nexport const t = SettingsTab;\n"],
      ['a type from src/settings', "import type { PluginData } from '../../settings/types';\nexport type D = PluginData;\n"],
    ])('rejects importing %s', async (_name, code) => {
      const messages = await boundaryMessages(CORE_FILE, code);

      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatch(/^no-restricted-imports: /);
    });

    it.each([
      ['a type-only import from obsidian', "import type { App } from 'obsidian';\nexport type A = App;\n"],
      ['an inline type import from obsidian', "import { type App, type TFile } from 'obsidian';\nexport type A = [App, TFile];\n"],
      ['a type re-export from obsidian', "export type { App } from 'obsidian';\n"],
      ['a sibling core module', "import { x } from '../git/GitRunner';\nexport const y = x;\n"],
      ['the shared helpers and node modules', "import { join } from 'node:path';\nimport { relativeTime } from '../../shared/relativeTime';\nexport const f = [join, relativeTime];\n"],
    ])('allows %s', async (_name, code) => {
      expect(await boundaryMessages(CORE_FILE, code)).toEqual([]);
    });

    it('names the layer rule in the message', async () => {
      const [message] = await boundaryMessages(CORE_FILE, "import { STRINGS } from '../../ui/strings';\nexport const s = STRINGS;\n");

      expect(message).toContain('src/core must not import from src/ui');
    });

    it('applies to files in nested folders such as src/core/git', async () => {
      const messages = await boundaryMessages('src/core/git/Probe.ts', "import { Notice } from 'obsidian';\nexport const n = Notice;\n");

      expect(messages).toHaveLength(1);
    });
  });

  describe('src/ui', () => {
    it.each([
      ['src/core/git directly', "import { GitRunner } from '../../core/git/GitRunner';\nexport const r = GitRunner;\n"],
      ['a type from src/core/git', "import type { GitError } from '../../core/git/errors';\nexport type E = GitError;\n"],
      ['the src/core/git folder itself', "import { x } from '../../core/git';\nexport const y = x;\n"],
    ])('rejects importing %s', async (_name, code) => {
      const messages = await boundaryMessages(UI_FILE, code);

      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain('go through RepoStore and the services');
    });

    it.each([
      ['RepoStore', "import { RepoStore } from '../../core/repo/RepoStore';\nexport const r = RepoStore;\n"],
      ['a service', "import { StatusService } from '../../core/services/StatusService';\nexport const s = StatusService;\n"],
      ['obsidian values', "import { ItemView } from 'obsidian';\nexport const v = ItemView;\n"],
      ['shared helpers', "import { Badge } from '../../shared/Badge';\nexport const b = Badge;\n"],
    ])('allows importing %s', async (_name, code) => {
      expect(await boundaryMessages(UI_FILE, code)).toEqual([]);
    });
  });

  describe('everything else', () => {
    it('does not restrict src/main.ts, src/settings or src/shared', async () => {
      const wiring = "import { MultiGitView } from './ui/sidebar/MultiGitView';\nimport { GitRunner } from './core/git/GitRunner';\nexport const w = [MultiGitView, GitRunner];\n";

      expect(await boundaryMessages('src/main.ts', wiring)).toEqual([]);
      expect(await boundaryMessages('src/settings/Probe.ts', "import { GitRunner } from '../core/git/GitRunner';\nexport const g = GitRunner;\n")).toEqual([]);
      expect(await boundaryMessages('src/shared/Probe.ts', "import { Notice } from 'obsidian';\nexport const n = Notice;\n")).toEqual([]);
    });
  });

  describe('the project configuration', () => {
    async function rulesFor(relativePath: string): Promise<unknown> {
      const config = (await new ESLint({ cwd: ROOT }).calculateConfigForFile(join(ROOT, relativePath))) as { rules?: Record<string, unknown> };
      return config.rules?.['no-restricted-imports'];
    }

    it('applies the core boundary rule to src/core, as an error', async () => {
      const rule = (await rulesFor(CORE_FILE)) as [number | string, { paths: { name: string; allowTypeImports?: boolean }[]; patterns: { group: string[] }[] }];

      expect(rule[0]).toBe(2);
      expect(rule[1].paths).toEqual([expect.objectContaining({ name: 'obsidian', allowTypeImports: true })]);
      expect(rule[1].patterns.flatMap((pattern) => pattern.group)).toEqual(expect.arrayContaining(['**/ui/**', '**/settings/**']));
    });

    it('applies the ui boundary rule to src/ui, as an error', async () => {
      const rule = (await rulesFor(UI_FILE)) as [number | string, { patterns: { group: string[] }[] }];

      expect(rule[0]).toBe(2);
      expect(rule[1].patterns.flatMap((pattern) => pattern.group)).toContain('**/core/git/**');
    });

    it('leaves src/main.ts without the restriction', async () => {
      const rule = (await rulesFor('src/main.ts')) as [number | string] | undefined;

      expect(rule === undefined || rule[0] === 0).toBe(true);
    });
  });
});
