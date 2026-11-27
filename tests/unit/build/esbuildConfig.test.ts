import { builtinModules, createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { build, type BuildOptions, type Metafile } from 'esbuild';
import { describe, expect, it } from 'vitest';

import { createBuildOptions, externals } from '../../../esbuild.config.mjs';
import { readManifest } from '../../helpers/pluginManifest';
import * as obsidianStub from '../../stubs/obsidian';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** Bundles `contents` (as if it were src/main.ts) with the real build options, in memory. */
async function bundle(contents: string, production = true): Promise<{ code: string; metafile: Metafile }> {
  const { entryPoints: _entryPoints, ...options }: BuildOptions = createBuildOptions({ production });
  const result = await build({
    ...options,
    stdin: { contents, resolveDir: ROOT, sourcefile: 'probe.ts', loader: 'ts' },
    write: false,
    metafile: true,
    logLevel: 'silent',
  });
  const output = result.outputFiles?.[0];
  if (!output) throw new Error('esbuild produced no output');
  return { code: output.text, metafile: result.metafile };
}

function inputPaths(metafile: Metafile): string[] {
  return Object.keys(metafile.inputs);
}

function externalImports(metafile: Metafile): string[] {
  return Object.values(metafile.outputs)
    .flatMap((output) => output.imports)
    .filter((entry) => entry.external)
    .map((entry) => entry.path);
}

describe('esbuild.config.mjs', () => {
  describe('options', () => {
    it('builds src/main.ts into a CommonJS main.js for the browser platform and es2021', () => {
      const options = createBuildOptions({ production: true });

      expect(options.entryPoints).toEqual([resolve(ROOT, 'src', 'main.ts')]);
      expect(options.outfile).toBe(resolve(ROOT, 'main.js'));
      expect(options).toMatchObject({ bundle: true, format: 'cjs', target: 'es2021', platform: 'browser' });
    });

    it('uses an inline sourcemap in development only', () => {
      expect(createBuildOptions({ production: false }).sourcemap).toBe('inline');
      expect(createBuildOptions({ production: true }).sourcemap).toBe(false);
    });

    it('keeps Obsidian, Electron, Node and the CodeMirror and Lezer packages Obsidian provides out of the bundle', () => {
      expect(externals).toEqual(
        expect.arrayContaining([
          'obsidian',
          'electron',
          'node:*',
          'child_process',
          'fs',
          'path',
          'os',
          '@codemirror/state',
          '@codemirror/view',
          '@codemirror/language',
          '@lezer/common',
          '@lezer/highlight',
          '@lezer/lr',
        ]),
      );
      for (const name of builtinModules) expect(externals).toContain(name);
    });

    it('does not mark @codemirror/merge as external: it must be bundled', () => {
      expect(externals).not.toContain('@codemirror/merge');
      expect(externals).not.toContain('@codemirror/*');
    });
  });

  describe('bundling', () => {
    it('bundles @codemirror/merge but resolves @codemirror/state, view and language to the instances Obsidian provides', async () => {
      const { metafile, code } = await bundle("import { MergeView } from '@codemirror/merge'; export { MergeView };");

      const inputs = inputPaths(metafile);
      expect(inputs.some((path) => path.includes('node_modules/@codemirror/merge/'))).toBe(true);
      for (const provided of ['state', 'view', 'language']) {
        expect(inputs.some((path) => path.includes(`node_modules/@codemirror/${provided}/`))).toBe(false);
      }
      expect(inputs.some((path) => path.includes('node_modules/@lezer/'))).toBe(false);
      expect(externalImports(metafile)).toEqual(expect.arrayContaining(['@codemirror/state', '@codemirror/view', '@codemirror/language']));
      expect(code).toContain('require("@codemirror/view")');
    });

    it('bundles simple-git and diff, and leaves child_process and the other Node modules to Node', async () => {
      const { metafile } = await bundle(
        "import { simpleGit } from 'simple-git'; import { diffWordsWithSpace } from 'diff'; export { simpleGit, diffWordsWithSpace };",
      );

      const inputs = inputPaths(metafile);
      expect(inputs.some((path) => path.includes('node_modules/simple-git/'))).toBe(true);
      expect(inputs.some((path) => path.includes('node_modules/diff/'))).toBe(true);
      const imports = externalImports(metafile);
      expect(imports.some((name) => name === 'child_process' || name === 'node:child_process')).toBe(true);
      for (const name of imports) {
        expect(name === 'obsidian' || name.startsWith('node:') || builtinModules.includes(name) || name.startsWith('@codemirror/')).toBe(true);
      }
    });

    it('produces a main.js that Obsidian can load: module.exports.default is the plugin class', async () => {
      const { code } = await bundle("export { default } from './src/main';");

      const module: { exports: { default?: new (app: unknown, manifest: unknown) => { load(): void; loadResult: Promise<void> } } } = { exports: {} };
      const required: string[] = [];
      const nodeRequire = createRequire(import.meta.url);
      // Obsidian provides `obsidian` and its CodeMirror and Lezer packages (the diff view and @codemirror/merge use
      // them), Electron provides the Node modules. Nothing else may be required at run time.
      const providedByObsidian = (name: string): boolean => externals.includes(name) && (name.startsWith('@codemirror/') || name.startsWith('@lezer/'));
      const fakeRequire = (name: string): unknown => {
        required.push(name);
        if (name === 'obsidian') return obsidianStub;
        if (providedByObsidian(name) || name.startsWith('node:') || builtinModules.includes(name)) return nodeRequire(name);
        throw new Error(`main.js required "${name}", which Obsidian would have to provide`);
      };
      vm.runInNewContext(code, { module, exports: module.exports, require: fakeRequire, process });

      expect(required).toContain('obsidian');
      const others = required.filter((name) => name !== 'obsidian' && !name.startsWith('node:') && !builtinModules.includes(name));
      expect(others.every(providedByObsidian)).toBe(true);
      const PluginClass = module.exports.default;
      expect(PluginClass).toBeTypeOf('function');
      const app = obsidianStub.createStubApp();
      // Do not scan the machine from this test: the workspace never reports that it is ready.
      app.workspace.onLayoutReady = () => undefined;
      const plugin = new PluginClass!(app, readManifest());
      plugin.load();
      await plugin.loadResult;
      expect([...app.commands.commands.keys()]).toEqual([
        'multi-git:open',
        'multi-git:rescan',
        'multi-git:commit',
        'multi-git:new-branch',
        'multi-git:switch-branch',
        'multi-git:fetch',
        'multi-git:pull',
        'multi-git:push',
        'multi-git:merge-into-main',
        'multi-git:request-review',
      ]);
      expect([...app.viewRegistry.viewByType.keys()]).toEqual(['multi-git-sidebar', 'multi-git-diff', 'multi-git-resolver']);
    });
  });
});
