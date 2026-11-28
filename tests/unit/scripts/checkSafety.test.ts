import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { formatViolations, parseNameStatusZ, runSafetyChecks } from '../../../scripts/check-safety.mjs';
import { commitFile, createSandbox, type Sandbox, setIdentity } from '../../helpers/gitFixtures';

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'scripts', 'check-safety.mjs');

/** The em dash, built from its code point so that this very file stays clean. */
const EM = String.fromCodePoint(0x2014);

/** Joins pieces, so the forbidden test markers are never spelled out in this file (it is scanned too). */
const frag = (...parts: string[]): string => parts.join('');

interface Project {
  sandbox: Sandbox;
  root: string;
  write(path: string, content: string): void;
  remove(path: string): void;
  run(): ReturnType<typeof runSafetyChecks>;
}

function createProject(files: Record<string, string> = {}): Project {
  const sandbox = createSandbox('mgit-safety-');
  const root = sandbox.path('project');
  mkdirSync(root);
  const write = (path: string, content: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  for (const [path, content] of Object.entries(files)) write(path, content);
  return {
    sandbox,
    root,
    write,
    remove: (path) => {
      rmSync(join(root, path));
    },
    run: () => runSafetyChecks({ root, env: sandbox.env }),
  };
}

function rulesOf(result: ReturnType<typeof runSafetyChecks>): string[] {
  return result.violations.map((v) => v.rule);
}

describe('scripts/check-safety.mjs', () => {
  describe('parseNameStatusZ', () => {
    it('reads NUL-separated entries, with two paths for renames and copies', () => {
      const output = ['D', 'tests/a.test.ts', 'R100', 'old name.ts', 'new name.ts', 'M', 'src/m.ts', 'C75', 'x.ts', 'y.ts', ''].join('\0');

      expect(parseNameStatusZ(output)).toEqual([
        { status: 'D', path: 'tests/a.test.ts' },
        { status: 'R', path: 'old name.ts', newPath: 'new name.ts' },
        { status: 'M', path: 'src/m.ts' },
        { status: 'C', path: 'x.ts', newPath: 'y.ts' },
      ]);
      expect(parseNameStatusZ('')).toEqual([]);
    });
  });

  describe('forbidden patterns in src/', () => {
    const cases: [rule: string, name: string, code: string][] = [
      ['force-with-lease', 'force-with-lease flag', "await git.push(['origin', '--force-with-lease']);"],
      ['force', 'force flag', "await git.push(['origin', '--force']);"],
      ['reset-hard', 'reset --hard in a command string', "exec('git reset --hard HEAD');"],
      ['reset-hard', "'reset', '--hard' argument array", "await git.raw(['reset', '--hard']);"],
      ['rebase', 'rebase as a command', "await git.raw(['rebase', 'main']);"],
      ['rebase', 'rebase in a comment', '// we could rebase here'],
      ['rebase', 'a rebase flag', "await git.pull(['--rebase']);"],
      ['rebase', 'rebase as a command next to an allowed name', "await git.raw(['rebase', 'main']); const a = 'rebase-merge';"],
      ['rebase', 'rebase-merge as a flag', "await git.pull(['--rebase-merge']);"],
      ['rebase', 'a longer name that starts like an allowed one', "const folder = 'rebase-merges';"],
      ['rebase', 'rebase-apply with more attached to it', "const folder = 'rebase-apply-all';"],
      ['rebase', 'an allowed name glued to another word', "const folder = 'prerebase-merge';"],
      ['clean-fd', 'clean -fd in a command string', "exec('git clean -fd');"],
      ['clean-fd', 'clean with combined flags', "await git.raw(['clean', '-fdx']);"],
      ['clean-fd', 'clean with separate flags', "await git.raw(['clean', '-f', '-d']);"],
      ['clean-fd', 'clean -f -d in a command string', "exec('git clean -f -d');"],
      ['clean-fd', 'clean -d -f in a command string', "exec('git clean -d -f');"],
      ['clean-fd', 'clean with a quiet flag first', "await git.raw(['clean', '-q', '-fd']);"],
      ['clean-fd', 'clean with the flags mixed up', "await git.raw(['clean', '-xdf']);"],
      ['clean-fd', 'clean in a multi-line array', "await git.raw(['clean',\n  '-f',\n  '-d',\n]);"],
      ['clean-fd', 'clean with long flags', "exec('git clean --force --directories');"],
      ['force-push', 'push -f as an array', "await git.raw(['push', '-f']);"],
      ['force-push', 'push -f in a command string', "exec('git push -f origin main');"],
      ['force-push', 'a trailing -f in a command string', "exec('git push origin main -f');"],
      ['force-push', 'push with combined short flags', "await git.raw(['push', 'origin', '-fu']);"],
      ['force-push', 'push through the git.push method', "await git.push(['-f', 'origin']);"],
      ['force-push', 'a force refspec in an array', "await git.raw(['push', 'origin', '+main:main']);"],
      ['force-push', 'a force refspec in a command string', "exec('git push origin +main:main');"],
      ['force-push', 'a force refspec built from a template', 'const spec = `+${branch}:${branch}`;'],
      ['force-push', 'a plus before a single branch', "await git.raw(['push', 'origin', '+HEAD']);"],
      ['inner-html', 'innerHTML', 'el.innerHTML = markup;'],
      ['outer-html', 'outerHTML', 'el.outerHTML = markup;'],
      ['insert-adjacent-html', 'insertAdjacentHTML', "el.insertAdjacentHTML('beforeend', markup);"],
      ['console', 'console.log', "console.log('debug');"],
      ['console', 'console.error', 'console.error(error);'],
      ['em-dash', 'an em dash in a ts file', `const text = 'Done ${EM} saved';`],
    ];

    it.each(cases)('flags %s: %s', (rule, _name, code) => {
      const project = createProject({ 'src/core/bad.ts': `// first line\n${code}\n` });

      const result = project.run();

      expect(rulesOf(result)).toContain(rule);
      const hit = result.violations.find((v) => v.rule === rule);
      expect(hit).toMatchObject({ file: 'src/core/bad.ts', line: 2 });
      expect(formatViolations(result.violations)).toContain(`src/core/bad.ts:2: [${rule}]`);
    });

    it('accepts the safe code that the plugin needs', () => {
      const project = createProject({
        'src/core/git/ok.ts': [
          "await git.raw(['pull', '--no-rebase', '--no-edit']);",
          "const markers = ['CHERRY_PICK_HEAD', 'rebase-merge', 'rebase-apply'];",
          "await git.raw(['reset', '--merge']);",
          "await git.raw(['push', '--set-upstream', 'origin', 'main']);",
          "await git.raw(['clean', '-f', '--', 'one-untracked-file.md']);",
          "await git.raw(['clean', '-n', '-d']);",
          "exec('git clean -n -d');",
          "await git.raw(['push', '-u', 'origin', 'main']);",
          "await git.raw(['push', 'origin', 'feature/x']);",
          "const offset = '+00:00'; lines.push('-f'); out.push(`+${count}`);",
          "await git.raw(['restore', '--staged', '--', 'a.md']);",
          'const forced = false; const consoleLike = 1; const clean = true; const cleaning = "d";',
          'el.setText(message); el.createDiv({ cls: "mgit-row" });',
        ].join('\n'),
        'src/style/base/ok.css': '.mgit-x { color: var(--color-red); background-color: var(--background-primary); }',
      });

      const result = project.run();

      expect(result.violations).toEqual([]);
      expect(result.scanned.src).toBe(2);
    });

    it('scans every folder below src/ and every text file type, but not node_modules', () => {
      const project = createProject({
        'src/a/b/c/deep.ts': 'el.innerHTML = x;',
        'src/style/x.css': '/* console.log */',
        'src/node_modules/pkg/index.js': 'console.log(1);',
      });

      const result = project.run();

      expect(result.violations.map((v) => v.file).sort()).toEqual(['src/a/b/c/deep.ts', 'src/style/x.css']);
    });

    it('does not apply the source patterns to tests/ or scripts/', () => {
      const project = createProject({
        'tests/unit/helper.ts': "console.log('allowed in tests'); el.innerHTML = ''; git.raw(['rebase']);",
        'scripts/tool.mjs': "console.log('--force-recreate');",
      });

      expect(project.run().violations).toEqual([]);
    });

    it('reports an em dash in a test file too', () => {
      const project = createProject({ 'tests/unit/a.test.ts': `// note ${EM} note\n` });

      expect(rulesOf(project.run())).toEqual(['em-dash']);
    });
  });

  describe('American spellings in src/ui/strings.ts', () => {
    const cases: [word: string, text: string][] = [
      ['color', 'Pick a color for the branch'],
      ['color', 'Colors'],
      ['behavior', 'Unexpected behavior'],
      ['organiz', 'Your organization'],
      ['organiz', 'Organizing branches'],
      ['favorite', 'Favorite branches'],
      ['center', 'Shown in the center'],
      ['analyz', 'Analyzing changes'],
      ['finaliz', 'Finalize the merge'],
      ['canceled', 'The merge was canceled'],
      ['authoriz', 'Authorize the request'],
      ['minimiz', 'Minimize the panel'],
      ['normaliz', 'Normalized paths'],
      ['optimiz', 'Optimization of the graph'],
      ['utiliz', 'Utilizing the cache'],
      ['yze', 'Paralyze the queue'],
      ['gray', 'Shown in gray'],
      ['catalog', 'The branch catalog'],
    ];

    it.each(cases)('flags "%s": %s', (_word, text) => {
      const project = createProject({ 'src/ui/strings.ts': `export const S = {\n  label: '${text}',\n};\n` });

      const result = project.run();

      expect(rulesOf(result)).toEqual(['american-spelling']);
      expect(result.violations[0]).toMatchObject({ file: 'src/ui/strings.ts', line: 2 });
    });

    it('accepts British spellings and CSS identifiers', () => {
      const project = createProject({
        'src/ui/strings.ts': [
          'export const S = {',
          "  a: 'Pick a colour for the branch',",
          "  b: 'Behaviour of the centre column, organised and cancelled',",
          "  c: 'var(--color-red) and text-center are CSS identifiers',",
          "  d: 'Favourite, analyse, finalise',",
          '};',
        ].join('\n'),
      });

      expect(project.run().violations).toEqual([]);
    });

    it('accepts the ordinary words that merely end in ize, and says so in the allow-list', () => {
      const project = createProject({
        'src/ui/strings.ts': "export const S = {\n  a: 'Size, sizes, sized and sizing',\n  b: 'Resize the panel; the prize was seized',\n};\n",
      });

      expect(project.run().violations).toEqual([]);
    });

    it('only looks at the words of strings and comments: a color key or a colorLabel property is code, not wording', () => {
      const project = createProject({
        'src/ui/strings.ts': [
          'export const S = {',
          "  color: 'Colour',",
          "  colorLabel: 'Colour of the branch',",
          "  swatch: { color: 'var(--color-red)' },",
          '};',
          'const color = S.color;',
          'export const colorOf = (branch: string) => `${color}-${branch}`;',
        ].join('\n'),
      });

      expect(project.run().violations).toEqual([]);
    });

    it('still flags color as a plain word in a string value, a template and a comment', () => {
      const project = createProject({
        'src/ui/strings.ts': [
          'export const S = {',
          "  color: 'Pick a color',",
          '  other: `The ${count} colors`,',
          '  // Pick a color for the branch',
          "  quoted: \"Gray\",",
          '};',
        ].join('\n'),
      });

      const result = project.run();

      expect(result.violations.map((v) => v.line)).toEqual([2, 3, 4, 5]);
      expect(rulesOf(result)).toEqual(['american-spelling', 'american-spelling', 'american-spelling', 'american-spelling']);
    });

    it('only checks strings.ts, not every file', () => {
      const project = createProject({ 'src/ui/other.ts': "const color = 'red'; const center = 1;" });

      expect(project.run().violations).toEqual([]);
    });

    it('is fine when strings.ts does not exist yet', () => {
      expect(createProject({ 'src/main.ts': 'export {};' }).run().violations).toEqual([]);
    });
  });

  describe('skipped and focused tests', () => {
    const cases: [rule: string, name: string, code: string][] = [
      ['skipped-test', 'a skipped test', frag("it", ".", "skip", "('x', () => {});")],
      ['skipped-test', 'a skipped suite', frag("describe", ".", "skip", "('x', () => {});")],
      ['skipped-test', 'a conditional skip', frag("it", ".", "skipIf", "(true)('x', () => {});")],
      ['skipped-test', 'a disabled test', frag("x", "it", "('x', () => {});")],
      ['skipped-test', 'a skipped each table', frag("it", ".", "skip", ".each([1])('x', () => {});")],
      ['skipped-test', 'a skipped concurrent test', frag("it", ".", "concurrent", ".", "skip", "('x', async () => {});")],
      ['skipped-test', 'a runIf condition', frag("it", ".", "runIf", "(false)('x', () => {});")],
      ['skipped-test', 'a todo test', frag("it", ".", "todo", "('later');")],
      ['skipped-test', 'a disabled suite', frag("x", "describe", "('x', () => {});")],
      ['skipped-test', 'a disabled test (xtest)', frag("x", "test", "('x', () => {});")],
      ['focused-test', 'a focused each table', frag("it", ".", "only", ".each([1])('x', () => {});")],
      ['focused-test', 'a focused suite (jasmine style)', frag("f", "describe", "('x', () => {});")],
      ['focused-test', 'a focused test', frag("it", ".", "only", "('x', () => {});")],
      ['focused-test', 'a focused suite', frag("describe", ".", "only", "('x', () => {});")],
      ['focused-test', 'a focused test (jasmine style)', frag("f", "it", "('x', () => {});")],
    ];

    it.each(cases)('flags %s: %s', (rule, _name, code) => {
      const project = createProject({ 'tests/unit/a.test.ts': `import { it } from 'vitest';\n${code}\n` });

      const result = project.run();

      expect(rulesOf(result)).toEqual([rule]);
      expect(result.violations[0]).toMatchObject({ file: 'tests/unit/a.test.ts', line: 2 });
    });

    it('accepts ordinary tests', () => {
      const project = createProject({
        'tests/unit/a.test.ts': [
          "it('works', () => { expect(['a'].includes('a')).toBe(true); });",
          'const skipped = 1; const only = 2; const options = { skip: true, only: false };',
          'const benefit = fitness(); chart.fit(); exit(0); const maxit = 1;',
        ].join('\n'),
      });

      expect(project.run().violations).toEqual([]);
    });
  });

  describe('deleted test files', () => {
    function createRepoProject(): Project {
      const project = createProject();
      const { sandbox, root } = project;
      sandbox.git(root, 'init', '--initial-branch=main');
      setIdentity(sandbox, root, { name: 'Safety Tester', email: 'safety@example.test' });
      project.write('tests/unit/a.test.ts', "it('a', () => {});\n");
      project.write('tests/unit/b.test.mts', "it('b', () => {});\n");
      project.write('tests/unit/caf\u00e9 \u00fcn\u00efcode.test.ts', "it('unicode', () => {});\n");
      project.write('tests/helpers/helper.ts', 'export const x = 1;\n');
      project.write('src/main.ts', 'export {};\n');
      sandbox.git(root, 'add', '--all');
      sandbox.git(root, 'commit', '-m', 'Initial');
      return project;
    }

    it('flags a test file that was deleted compared with HEAD', () => {
      const project = createRepoProject();
      project.remove('tests/unit/a.test.ts');

      const result = project.run();

      expect(rulesOf(result)).toEqual(['deleted-test']);
      expect(result.violations[0]).toMatchObject({ file: 'tests/unit/a.test.ts' });
    });

    it('flags every deleted test, whatever its extension, and also when the deletion is staged', () => {
      const project = createRepoProject();
      project.remove('tests/unit/a.test.ts');
      project.remove('tests/unit/b.test.mts');
      project.sandbox.git(project.root, 'rm', '--cached', '--quiet', '--', 'tests/unit/b.test.mts');

      expect(project.run().violations.map((v) => v.file).sort()).toEqual(['tests/unit/a.test.ts', 'tests/unit/b.test.mts']);
    });

    it('flags a test that was renamed to a name vitest does not run', () => {
      const project = createRepoProject();
      const { sandbox, root } = project;
      sandbox.git(root, 'mv', 'tests/unit/a.test.ts', 'tests/unit/a.test.ts.disabled');
      sandbox.git(root, 'mv', 'tests/unit/b.test.mts', 'tests/unit/b.spec.mts');

      const result = project.run();

      expect(result.violations.map((v) => v.file).sort()).toEqual(['tests/unit/a.test.ts', 'tests/unit/b.test.mts']);
      expect(result.violations[0]?.message).toContain('which vitest does not run');
    });

    it('flags a test that was moved out of tests/', () => {
      const project = createRepoProject();
      project.sandbox.git(project.root, 'mv', 'tests/unit/a.test.ts', 'src/a.ts');

      expect(project.run().violations.map((v) => v.file)).toEqual(['tests/unit/a.test.ts']);
    });

    it('does not flag a test that was renamed to another name vitest runs', () => {
      const project = createRepoProject();
      mkdirSync(join(project.root, 'tests', 'unit', 'deeper'));
      project.sandbox.git(project.root, 'mv', 'tests/unit/a.test.ts', 'tests/unit/deeper/renamed.test.ts');

      expect(project.run().violations).toEqual([]);
    });

    it('handles test files with non-ASCII characters and spaces in their name', () => {
      const project = createRepoProject();
      const name = 'tests/unit/caf\u00e9 \u00fcn\u00efcode.test.ts';
      project.remove(name);

      const deleted = project.run();

      expect(deleted.violations.map((v) => v.file)).toEqual([name]);

      project.sandbox.git(project.root, 'checkout', '--', name);
      project.sandbox.git(project.root, 'mv', name, `${name}.off`);

      expect(project.run().violations.map((v) => v.file)).toEqual([name]);
    });

    it('does not flag deleted helpers or sources, nor edited, added or untracked tests', () => {
      const project = createRepoProject();
      project.remove('tests/helpers/helper.ts');
      project.remove('src/main.ts');
      project.write('tests/unit/a.test.ts', "it('a, edited', () => {});\n");
      commitFile(project.sandbox, project.root, 'tests/unit/new.test.ts', "it('n', () => {});\n", 'Add a test');
      project.write('tests/unit/untracked.test.ts', "it('u', () => {});\n");

      expect(project.run().violations).toEqual([]);
    });

    it('is skipped with a note outside a git repository', () => {
      const project = createProject({ 'tests/unit/a.test.ts': "it('a', () => {});\n" });

      const result = project.run();

      expect(result.violations).toEqual([]);
      expect(result.notes.join('\n')).toContain('deleted-test check skipped');
    });
  });

  describe('command line', () => {
    function run(args: string[], env: NodeJS.ProcessEnv): { status: number | null; stdout: string; stderr: string } {
      const result = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env });
      return { status: result.status, stdout: result.stdout, stderr: result.stderr };
    }

    it('exits 0 and says OK for a clean project', () => {
      const project = createProject({ 'src/main.ts': 'export {};\n' });

      const result = run(['--root', project.root], project.sandbox.env);

      expect(result.status).toBe(0);
      expect(result.stdout).toContain('check-safety: OK');
    });

    it('exits 1 and lists each violation with file, line and rule', () => {
      const project = createProject({ 'src/main.ts': "export {};\nconsole.log('x');\nel.innerHTML = '';\n" });

      const result = run(['--root', project.root], project.sandbox.env);

      expect(result.status).toBe(1);
      expect(result.stderr).toContain('src/main.ts:2: [console]');
      expect(result.stderr).toContain('src/main.ts:3: [inner-html]');
      expect(result.stderr).toContain('FAILED with 2 violations');
    });

    it('exits 2 for bad arguments', () => {
      const project = createProject();

      expect(run(['--root'], project.sandbox.env).status).toBe(2);
      expect(run(['--root', join(project.root, 'missing')], project.sandbox.env).status).toBe(2);
    });
  });
});
