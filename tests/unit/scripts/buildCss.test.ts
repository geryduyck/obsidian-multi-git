import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildCss } from '../../../scripts/build-css.mjs';
import { createSandbox } from '../../helpers/gitFixtures';

function createStyleProject(files: Record<string, string>): { root: string; build: () => ReturnType<typeof buildCss>; styles: () => string } {
  const sandbox = createSandbox('mgit-css-');
  const root = sandbox.path('project');
  for (const [path, content] of Object.entries(files)) sandbox.writeFile(join(root, 'src', 'style'), path, content);
  return {
    root,
    build: () => buildCss({ root }),
    styles: () => readFileSync(join(root, 'styles.css'), 'utf8'),
  };
}

describe('scripts/build-css.mjs', () => {
  it('concatenates the modules in the order index.css lists them, each under a header with its path', () => {
    const project = createStyleProject({
      'index.css': '/* comment */\n@import url("./base/b.css");\n@import "./components/a.css";\n',
      'base/b.css': '.mgit-b { color: red; }\n',
      'components/a.css': '.mgit-a { color: blue; }\n',
    });

    const { errors, output } = project.build();

    expect(errors).toEqual([]);
    expect(project.styles()).toBe(output);
    expect(output.indexOf('.mgit-b')).toBeLessThan(output.indexOf('.mgit-a'));
    expect(output).toContain('base/b.css');
    expect(output).toContain('components/a.css');
    expect(output).toMatch(/^\/\* Multi Git plugin styles\./);
  });

  it('fails on a listed file that does not exist, and writes nothing', () => {
    const project = createStyleProject({
      'index.css': '@import url("./base/missing.css");\n@import url("./base/present.css");\n',
      'base/present.css': '.mgit-x {}\n',
    });

    const { errors } = project.build();

    expect(errors).toEqual(['Missing CSS file: base/missing.css']);
    expect(existsSync(join(project.root, 'styles.css'))).toBe(false);
  });

  it('fails on a css file that index.css does not list', () => {
    const project = createStyleProject({
      'index.css': '@import url("./base/listed.css");\n',
      'base/listed.css': '.mgit-x {}\n',
      'base/forgotten.css': '.mgit-y {}\n',
    });

    expect(project.build().errors).toEqual(['CSS file not listed in src/style/index.css: base/forgotten.css']);
  });

  it.each([
    ['a path outside src/style', '../../outside.css'],
    ['a file that is not css', './base/readme.txt'],
  ])('fails on %s', (_name, importPath) => {
    const project = createStyleProject({
      'index.css': `@import url("${importPath}");\n`,
      'base/readme.txt': 'not css',
    });

    expect(project.build().errors).toEqual([`Invalid @import in src/style/index.css: ${importPath}`]);
  });

  it('fails when index.css has no imports or does not exist', () => {
    expect(createStyleProject({ 'index.css': '/* nothing */\n' }).build().errors).toEqual(['No @import entries found in src/style/index.css']);
    expect(createStyleProject({ 'other.css': '.x {}\n' }).build().errors).toEqual(['Missing src/style/index.css']);
  });

  it('builds the real stylesheet of the plugin with only .mgit- classes', () => {
    const { errors, output } = buildCss({ root: join(import.meta.dirname, '..', '..', '..') });

    expect(errors).toEqual([]);
    const withoutComments = output.replace(/\/\*[\s\S]*?\*\//g, '');
    const classes = [...withoutComments.matchAll(/\.([a-zA-Z_][\w-]*)/g)].map((match) => match[1] ?? '');
    expect(classes.length).toBeGreaterThan(0);
    for (const name of classes) expect(name).toMatch(/^mgit-/);
  });
});
