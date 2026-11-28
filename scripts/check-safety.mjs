#!/usr/bin/env node
/**
 * Safety gate (development-instructions.md section 4, item 5).
 *
 * Fails when
 *   - src/ contains a forbidden git operation or a forbidden DOM or logging API;
 *   - a .ts file under src/ or tests/ contains the em dash character;
 *   - src/ui/strings.ts contains a common American spelling;
 *   - a test is skipped or focused, or a test file was deleted compared with HEAD.
 *
 * Usage: node scripts/check-safety.mjs [--root <dir>]
 *
 * Because the patterns are matched anywhere in src/, comments and strings included, never write
 * the forbidden words there, not even to explain why they are forbidden. The exceptions are the
 * safe flag `--no-rebase`, which the pull command has to pass, and the two names `rebase-merge` and
 * `rebase-apply`, which the conflict code looks for in the git folder (it only detects them).
 *
 * The git checks are deliberately cheap: regular expressions plus a look at the words around a
 * `clean` or `push`, not a parser. They catch the usual spellings (string and array forms, split
 * flags, multi-line arrays), not every conceivable way to build a command.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isMainModule } from './lib/is-main.mjs';

const EM_DASH = '\u2014';

/** File extensions that are read as text. Everything else (images, fonts, ...) is skipped. */
const TEXT_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.css', '.json', '.md', '.html', '.txt']);

/**
 * Patterns that must not appear anywhere under src/.
 * `message` is what the developer sees; keep it actionable.
 */
const SOURCE_RULES = [
  { id: 'force-with-lease', pattern: /--force-with-lease/g, message: 'force push is forbidden (never overwrite remote history)' },
  { id: 'force', pattern: /--force(?!-with-lease)/g, message: 'a force flag is forbidden (never force a git operation)' },
  { id: 'reset-hard', pattern: /reset\s+--hard/g, message: 'a hard reset is forbidden (it destroys uncommitted work)' },
  { id: 'reset-hard', pattern: /['"`]reset['"`]\s*,\s*['"`]--hard['"`]/g, message: 'a hard reset is forbidden (it destroys uncommitted work)' },
  { id: 'reset-hard', pattern: /['"`]--hard['"`]/g, message: 'a hard reset is forbidden (it destroys uncommitted work)' },
  // `--no-rebase` is the safe flag that makes pull merge instead of rewriting history, so it is allowed. So are exactly the names of the two
  // folders git keeps while a history rewrite waits (`rebase-merge`, `rebase-apply`): the plugin only looks for them, to leave such a
  // conflict to the tool that started it. Anything longer or attached to another word (`--rebase-merge`, `rebase-merges`) still fails.
  {
    id: 'rebase',
    pattern: /(?<!--no-)(?!(?<![\w-])rebase-(?:merge|apply)(?![\w-]))rebase/gi,
    message: 'history rewriting is forbidden: the plugin never rewrites commits (only --no-rebase, and the names rebase-merge and rebase-apply, are allowed)',
  },
  { id: 'inner-html', pattern: /\binnerHTML\b/g, message: 'innerHTML is forbidden (use the Obsidian DOM API: createEl, createDiv, setText)' },
  { id: 'outer-html', pattern: /\bouterHTML\b/g, message: 'outerHTML is forbidden (use the Obsidian DOM API)' },
  { id: 'insert-adjacent-html', pattern: /\binsertAdjacentHTML\b/g, message: 'insertAdjacentHTML is forbidden (use the Obsidian DOM API)' },
  { id: 'console', pattern: /\bconsole\./g, message: 'console output is forbidden (show a Notice or keep the detail in the error)' },
];

/**
 * Specific American spellings that must not appear in src/ui/strings.ts (the UI is British English).
 * The lookbehind and lookahead keep CSS identifiers such as `--color-red` out of it.
 */
const AMERICAN_SPELLINGS = [
  { word: 'color', hint: 'colour', pattern: /(?<![\w-])color(?:s|ed|ing|ful)?(?![\w-])/gi },
  { word: 'behavior', hint: 'behaviour', pattern: /(?<![\w-])behavior(?:s|al)?(?![\w-])/gi },
  { word: 'favorite', hint: 'favourite', pattern: /(?<![\w-])favorite\w*/gi },
  { word: 'center', hint: 'centre', pattern: /(?<![\w-])center(?:s|ed|ing)?(?![\w-])/gi },
  { word: 'gray', hint: 'grey', pattern: /(?<![\w-])gray(?![\w-])/gi },
  { word: 'catalog', hint: 'catalogue', pattern: /(?<![\w-])catalog(?:s|ed|ing)?(?![\w-])/gi },
  { word: 'canceled', hint: 'cancelled', pattern: /(?<![\w-])cancel(?:ed|ing)(?![\w-])/gi },
];

/**
 * Every word ending in -ize, -ization, -yze (organize, authorize, minimize, normalize, analyze, ...)
 * is American: British English writes -ise, -isation, -yse.
 */
const AMERICAN_IZE = /(?<![\w-])[A-Za-z]+(?:iz(?:e|ed|es|ing|ation|ations)|yz(?:e|ed|es|ing))(?![\w-])/g;

/**
 * Words that merely end in "ize" and are spelled the same in British English. This is the whole
 * allow-list: add a stem here, with its reason, only when a real word is flagged wrongly.
 */
const IZE_EXCEPTION_STEMS = ['size', 'resize', 'downsize', 'upsize', 'oversize', 'undersize', 'prize', 'seize', 'capsize', 'maize', 'baize'];
const IZE_EXCEPTIONS = new Set(IZE_EXCEPTION_STEMS.flatMap((stem) => [stem, `${stem}s`, `${stem}d`, `${stem.slice(0, -1)}ing`]));

/**
 * Test markers that silently reduce coverage: skipped, conditional, todo and focused tests,
 * including the `.each` variants and the old jasmine-style names.
 */
const TEST_MARKERS = [
  {
    id: 'skipped-test',
    pattern: /\.skip\b(?:\.\w+)*\s*\(|\.(?:skipIf|runIf|todo)\s*\(|(?<![.\w$])(?:xit|xtest|xdescribe)\s*\(/g,
    message: 'a skipped, conditional or todo test is not allowed: fix the test or the code',
  },
  {
    id: 'focused-test',
    pattern: /\.only\b(?:\.\w+)*\s*\(|(?<![.\w$])(?:fit|fdescribe)\s*\(/g,
    message: 'a focused test is not allowed: it hides every other test',
  },
];

/** Test files: anything below tests/ whose name contains `.test.`. */
const TEST_FILE = /^tests\/.*\.test\.[cm]?[jt]sx?$/;

/** What vitest runs (see `include` in vitest.config.ts). A test renamed to anything else is a disabled test. */
const RUNNABLE_TEST_FILE = /^tests\/.*\.test\.ts$/;

/** @typedef {{ rule: string, file: string, line: number, message: string }} Violation */

/** Lists the text files below `dir` as paths relative to `root`, with `/` separators. */
function listTextFiles(root, dir) {
  const start = join(root, dir);
  if (!existsSync(start)) return [];
  const files = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(full);
      } else if (entry.isFile() && TEXT_EXTENSIONS.has(extensionOf(entry.name))) {
        files.push(relative(root, full).split('\\').join('/'));
      }
    }
  };
  walk(start);
  return files.sort();
}

function extensionOf(name) {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot);
}

/** Every match of `pattern` in `text` as a 1-based line number. */
function matchLines(text, pattern) {
  const lines = [];
  for (const match of text.matchAll(pattern)) {
    lines.push(text.slice(0, match.index).split('\n').length);
  }
  return lines;
}

/** 1-based line number of `index` in `text`. */
function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

/** Splits the text between the quotes, commas and brackets of an argument list into words. */
function wordsOf(text) {
  return text.split(/[\s,'"`[\]()]+/).filter(Boolean);
}

/** Letters of a short-flag word such as `-fd` (empty for anything else). */
function shortFlagLetters(word) {
  const match = /^-([A-Za-z]+)$/.exec(word);
  return match?.[1] ?? '';
}

/**
 * Finds git commands that remove untracked directories (`clean` with both -f and -d, in any
 * spelling) and force pushes (-f in a short-flag group, or a `+` refspec). Returns `{ rule, index, message }`.
 *
 * It looks at the words around `clean` and `push` in three shapes: an argument array
 * (`['clean', '-q', '-fd']`, also over several lines), a command string (`git clean -f -d`), and the
 * `git.push(...)` method. It does not parse code, so an exotic way of building the arguments goes unseen.
 */
export function findGitCommandViolations(text) {
  const found = [];

  const cleanWindows = [
    ...[...text.matchAll(/['"`]clean['"`]([^\]]*)\]/g)].map((m) => ({ index: m.index, body: m[1] ?? '' })),
    ...[...text.matchAll(/\bclean[ \t]+((?:--?[A-Za-z][\w-]*[ \t]*)+)/g)].map((m) => ({ index: m.index, body: m[1] ?? '' })),
  ];
  for (const { index, body } of cleanWindows) {
    const letters = new Set();
    for (const word of wordsOf(body)) {
      if (word === '--force') letters.add('f');
      if (word === '--directories') letters.add('d');
      for (const letter of shortFlagLetters(word)) letters.add(letter);
    }
    if (letters.has('f') && letters.has('d')) {
      found.push({ rule: 'clean-fd', index, message: 'git clean on directories is forbidden (it deletes untracked work)' });
    }
  }

  const pushWindows = [
    { pattern: /['"`]push['"`]([^\]]*)\]/g, refspecs: true },
    { pattern: /\bpush[ \t]+([^\n;'"`)\]]*)/g, refspecs: true },
    { pattern: /\bgit\.push\(([^)]*)\)/g, refspecs: false },
  ];
  for (const { pattern, refspecs } of pushWindows) {
    for (const match of text.matchAll(pattern)) {
      for (const word of wordsOf(match[1] ?? '')) {
        const letters = shortFlagLetters(word);
        const isForceFlag = letters.length <= 3 && letters.includes('f');
        const isForceRefspec = refspecs && /^\+[\w$./{}-]*[A-Za-z$][\w$./{}:-]*$/.test(word);
        if (isForceFlag || isForceRefspec) {
          found.push({ rule: 'force-push', index: match.index, message: 'force push is forbidden (a -f flag or a + refspec overwrites remote history)' });
        }
      }
    }
  }
  for (const match of text.matchAll(/['"`]\+(?=[\w$./{}-]*[A-Za-z$])[\w$./{}-]+:[\w$./{}-]+['"`]/g)) {
    found.push({ rule: 'force-push', index: match.index, message: 'force push is forbidden (a + refspec overwrites remote history)' });
  }

  return found;
}

/**
 * The prose of a TypeScript file: the text of its strings and comments, with everything else
 * (identifiers, object keys, punctuation) blanked out and every line break kept, so that line numbers
 * still match. Spelling checks run on this, so a `color:` key or a `colorLabel` property is not
 * mistaken for a word in the user interface. It is a small scanner for plain data files such as
 * strings.ts, not a full lexer: regular expression literals are not understood.
 */
export function proseOf(text) {
  let out = '';
  let i = 0;
  const blank = (char) => (char === '\n' ? '\n' : ' ');
  while (i < text.length) {
    const char = text[i] ?? '';
    const next = text[i + 1];
    if (char === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') out += text[i++];
    } else if (char === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end < 0 ? text.length : end + 2;
      out += text.slice(i, stop);
      i = stop;
    } else if (char === "'" || char === '"' || char === '`') {
      out += ' ';
      i++;
      let depth = 0;
      while (i < text.length) {
        const c = text[i] ?? '';
        if (c === '\\' && i + 1 < text.length) {
          out += `${depth > 0 ? ' ' : c}${depth > 0 ? ' ' : text[i + 1]}`;
          i += 2;
        } else if (char === '`' && c === '$' && text[i + 1] === '{' && depth === 0) {
          out += '  ';
          depth = 1;
          i += 2;
        } else if (depth > 0) {
          if (c === '{') depth++;
          if (c === '}') depth--;
          out += blank(c);
          i++;
        } else if (c === char) {
          out += ' ';
          i++;
          break;
        } else if (c === '\n' && char !== '`') {
          break;
        } else {
          out += c;
          i++;
        }
      }
    } else {
      out += blank(char);
      i++;
    }
  }
  return out;
}

/**
 * Runs every check and returns the violations (empty when everything is fine).
 *
 * @param {{ root?: string, env?: NodeJS.ProcessEnv }} [options]
 *   `root` is the project root; `env` is the environment for the one git call (default: process.env).
 * @returns {{ violations: Violation[], notes: string[], scanned: { src: number, tests: number } }}
 */
export function runSafetyChecks({ root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), env = process.env } = {}) {
  /** @type {Violation[]} */
  const violations = [];
  /** @type {string[]} */
  const notes = [];
  const seen = new Set();
  const add = (rule, file, line, message) => {
    const key = `${rule}|${file}|${line}`;
    if (seen.has(key)) return;
    seen.add(key);
    violations.push({ rule, file, line, message });
  };

  const sourceFiles = listTextFiles(root, 'src');
  const testFiles = listTextFiles(root, 'tests');

  for (const file of sourceFiles) {
    const text = readFileSync(join(root, file), 'utf-8');
    for (const { id, pattern, message } of SOURCE_RULES) {
      for (const line of matchLines(text, pattern)) add(id, file, line, message);
    }
    for (const { rule, index, message } of findGitCommandViolations(text)) add(rule, file, lineOf(text, index), message);
  }

  for (const file of [...sourceFiles, ...testFiles]) {
    if (!file.endsWith('.ts')) continue;
    const text = readFileSync(join(root, file), 'utf-8');
    for (const line of matchLines(text, new RegExp(EM_DASH, 'g'))) {
      add('em-dash', file, line, 'the em dash character is forbidden: use a colon or a comma');
    }
  }

  const stringsFile = 'src/ui/strings.ts';
  if (existsSync(join(root, stringsFile))) {
    const prose = proseOf(readFileSync(join(root, stringsFile), 'utf-8'));
    for (const { word, hint, pattern } of AMERICAN_SPELLINGS) {
      for (const line of matchLines(prose, pattern)) {
        add('american-spelling', stringsFile, line, `American spelling "${word}": the UI is British English (use "${hint}")`);
      }
    }
    for (const match of prose.matchAll(AMERICAN_IZE)) {
      if (IZE_EXCEPTIONS.has(match[0].toLowerCase())) continue;
      add('american-spelling', stringsFile, lineOf(prose, match.index), `American spelling "${match[0]}": the UI is British English (use -ise, -isation or -yse)`);
    }
  }

  for (const file of testFiles) {
    const text = readFileSync(join(root, file), 'utf-8');
    for (const { id, pattern, message } of TEST_MARKERS) {
      for (const line of matchLines(text, pattern)) add(id, file, line, message);
    }
  }

  checkDeletedTests(root, env, add, notes);

  return { violations, notes, scanned: { src: sourceFiles.length, tests: testFiles.length } };
}

/**
 * Parses the output of `git diff -z --name-status`: NUL-separated words, where a rename or copy
 * is `R100 <old> <new>` and everything else is `<status> <path>`.
 *
 * @param {string} output
 * @returns {{ status: string, path: string, newPath?: string }[]}
 */
export function parseNameStatusZ(output) {
  const words = output.split('\0');
  const entries = [];
  let i = 0;
  while (i < words.length) {
    const status = words[i++] ?? '';
    if (status === '') continue;
    const kind = status.charAt(0);
    if (kind === 'R' || kind === 'C') {
      entries.push({ status: kind, path: words[i++] ?? '', newPath: words[i++] ?? '' });
    } else {
      entries.push({ status: kind, path: words[i++] ?? '' });
    }
  }
  return entries;
}

/**
 * Compares the working tree with HEAD and flags every test file that was deleted, or renamed (or
 * copied over) to a name that vitest does not run. Read-only. Paths are read NUL-separated and
 * unquoted, so names with spaces or non-ASCII characters are handled.
 */
function checkDeletedTests(root, env, add, notes) {
  let output;
  try {
    output = execFileSync('git', ['-c', 'core.quotePath=false', 'diff', '-z', '--name-status', '-M', 'HEAD'], {
      cwd: root,
      env: { ...env, GIT_OPTIONAL_LOCKS: '0' },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    notes.push('deleted-test check skipped: no git repository with a commit here');
    return;
  }
  for (const { status, path, newPath } of parseNameStatusZ(output)) {
    if (!TEST_FILE.test(path)) continue;
    if (status === 'D') {
      add('deleted-test', path, 1, 'a test file was deleted compared with HEAD: tests are never removed to get green');
    } else if ((status === 'R' || status === 'C') && !RUNNABLE_TEST_FILE.test(newPath ?? '')) {
      add('deleted-test', path, 1, `a test file was moved to ${newPath}, which vitest does not run: tests are never disabled by renaming`);
    }
  }
}

/** Formats violations for the terminal, one per line. */
export function formatViolations(violations) {
  return violations.map((v) => `${v.file}:${v.line}: [${v.rule}] ${v.message}`).join('\n');
}

function parseRoot(argv) {
  const index = argv.indexOf('--root');
  if (index < 0) return undefined;
  const value = argv[index + 1];
  if (!value) throw new Error('--root needs a folder');
  return resolve(value);
}

if (isMainModule(import.meta.url)) {
  let root;
  try {
    root = parseRoot(process.argv.slice(2));
    if (root && !statSync(root).isDirectory()) throw new Error(`${root} is not a folder`);
  } catch (error) {
    process.stderr.write(`check-safety: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  }

  const { violations, notes, scanned } = runSafetyChecks(root ? { root } : {});
  for (const note of notes) process.stdout.write(`check-safety: note: ${note}\n`);
  if (violations.length > 0) {
    process.stderr.write(`${formatViolations(violations)}\n`);
    process.stderr.write(`check-safety: FAILED with ${violations.length} violation${violations.length === 1 ? '' : 's'}\n`);
    process.exit(1);
  }
  process.stdout.write(`check-safety: OK (${scanned.src} files in src/, ${scanned.tests} in tests/)\n`);
}
