/**
 * Performance test (milestone M9, development instructions 3.1): the plugin on repositories of a realistic size, with isolated git
 * configuration and everything in a temp folder. Run it with `npm run test:perf`; it is not part of `npm test`.
 *
 * Targets, on the development machine (each is the median of three runs; the first run, with cold file caches, is printed too):
 *
 *   discovery of a vault with 20 repositories at different depths    under 2 s
 *   first history page, 200 commits (git, parsing and layout)        under 1 s
 *   status of a working tree with 2,000 files                        under 500 ms
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { discoverRepos } from '../../src/core/discovery/RepoDiscovery';
import { GraphService } from '../../src/core/services/GraphService';
import { type ChangesFixture, createChangesFixture } from '../helpers/changesFixture';
import { createSandbox, type Sandbox } from '../helpers/gitFixtures';

const RUNS = 3;

const TARGETS = { discoveryMs: 2_000, historyPageMs: 1_000, statusMs: 500 };

/** Times `work` a few times. */
async function measure(work: () => Promise<void>): Promise<{ runs: number[]; median: number }> {
  const runs: number[] = [];
  for (let run = 0; run < RUNS; run++) {
    const start = performance.now();
    await work();
    runs.push(performance.now() - start);
  }
  const median = [...runs].sort((a, b) => a - b)[Math.floor(RUNS / 2)] ?? 0;
  return { runs, median };
}

function report(what: string, target: number, result: { runs: number[]; median: number }): void {
  const runs = result.runs.map((ms) => `${ms.toFixed(0)} ms`).join(', ');
  process.stdout.write(`PERF ${what}: median ${result.median.toFixed(0)} ms (runs: ${runs}; target under ${target} ms)\n`);
}

/** Feeds `git fast-import`, so a repository with thousands of commits is built in a second or two. */
function fastImport(sandbox: Sandbox, dir: string, stream: string): void {
  const result = spawnSync('git', ['fast-import', '--quiet'], { cwd: dir, env: sandbox.env, input: stream, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (result.status !== 0) throw new Error(`git fast-import failed: ${result.stderr}`);
}

const IDENT = 'Perf Person <perf.person@example.test>';

/** One `commit` command of a fast-import stream. */
function importCommit(ref: string, mark: number, time: number, message: string, options: { from?: number; merge?: number; files: [string, string][] }): string {
  const lines = [`commit ${ref}`, `mark :${mark}`, `author ${IDENT} ${time} +0000`, `committer ${IDENT} ${time} +0000`, `data ${Buffer.byteLength(message)}`, message];
  if (options.from !== undefined) lines.push(`from :${options.from}`);
  if (options.merge !== undefined) lines.push(`merge :${options.merge}`);
  for (const [path, content] of options.files) lines.push(`M 100644 inline ${path}`, `data ${Buffer.byteLength(content)}`, content);
  return `${lines.join('\n')}\n\n`;
}

/** The stream of a repository with `total` commits on main, a short feature branch merged back every 100 commits, and a few branches left open. */
function historyStream(total: number): { stream: string; commits: number; merges: number; branches: number } {
  const chunks: string[] = [];
  const start = 1_700_000_000;
  let mark = 0;
  let mainTip = 0;
  let mainCommits = 0;
  let nextBranchAt = 100;
  let merges = 0;
  let branches = 0;
  const file = (n: number): [string, string] => [`notes/note-${n % 60}.md`, `Note ${n}\n`.repeat(3)];

  while (mark < total) {
    if (mainCommits >= nextBranchAt && mark + 4 <= total) {
      // A feature branch of three commits forks from the tip of main and is merged back.
      nextBranchAt += 100;
      const ref = `refs/heads/feature/work-${branches}`;
      let tip = mainTip;
      for (let step = 0; step < 3; step++) {
        mark += 1;
        chunks.push(importCommit(ref, mark, start + mark * 60, `Work on the feature ${branches}, step ${step + 1}`, { from: step === 0 ? tip : undefined, files: [file(mark)] }));
        tip = mark;
      }
      mark += 1;
      chunks.push(importCommit('refs/heads/main', mark, start + mark * 60, `Merge feature/work-${branches}`, { merge: tip, files: [file(mark)] }));
      mainTip = mark;
      mainCommits += 1;
      merges += 1;
      branches += 1;
      continue;
    }
    mark += 1;
    chunks.push(importCommit('refs/heads/main', mark, start + mark * 60, `Update the notes ${mark}`, { from: mark === 1 ? undefined : mainTip, files: [file(mark)] }));
    mainTip = mark;
    mainCommits += 1;
  }
  return { stream: chunks.join(''), commits: mark, merges, branches };
}

describe('performance (milestone M9)', () => {
  let sandbox: Sandbox;

  beforeAll(() => {
    sandbox = createSandbox('mgit-perf-', { persistent: true });
  });

  afterAll(() => {
    sandbox.cleanup();
  });

  it('finds the 20 repositories of a vault with repositories at different depths and a lot of noise in under 2 seconds', async () => {
    const vault = sandbox.path('vault');
    mkdirSync(vault);
    // 20 repositories: 5 at depth 1, 7 at depth 2, 5 at depth 3, 3 at depth 4.
    const layout = [
      ...Array.from({ length: 5 }, (_, index) => `client-${index}`),
      ...Array.from({ length: 7 }, (_, index) => `clients/team-${index}`),
      ...Array.from({ length: 5 }, (_, index) => `archive/2024/project-${index}`),
      ...Array.from({ length: 3 }, (_, index) => `deep/a/b/project-${index}`),
    ];
    for (const path of layout) {
      const dir = join(vault, path);
      mkdirSync(dir, { recursive: true });
      sandbox.git(dir, 'init');
      writeFileSync(join(dir, 'README.md'), '# Project\n');
    }
    // Noise: 300 note folders of 10 files, a node_modules with 50 folders, the Obsidian folder, and a chain deeper than the search depth.
    for (let folder = 0; folder < 300; folder++) {
      mkdirSync(join(vault, 'notes', `topic-${folder}`), { recursive: true });
      for (let note = 0; note < 10; note++) writeFileSync(join(vault, 'notes', `topic-${folder}`, `note-${note}.md`), 'text\n');
    }
    for (let folder = 0; folder < 50; folder++) {
      mkdirSync(join(vault, 'tools', 'node_modules', `package-${folder}`), { recursive: true });
      writeFileSync(join(vault, 'tools', 'node_modules', `package-${folder}`, 'index.js'), '');
    }
    mkdirSync(join(vault, '.obsidian', 'plugins', 'multi-git'), { recursive: true });
    mkdirSync(join(vault, 'x', 'x', 'x', 'x', 'x', 'x', 'x', 'x'), { recursive: true });

    const scan = async (): Promise<void> => {
      const result = await discoverRepos({ basePath: vault, mode: 'multi', singleRepoPath: '', excludedFolders: [], maxDepth: 4, configDir: '.obsidian' });
      if (result.status !== 'ok') throw new Error(`The scan ended with ${result.status}`);
      expect(result.repos.map((repo) => repo.vaultPath).sort()).toEqual([...layout].sort());
    };
    const result = await measure(scan);
    report('discovery of 20 repositories', TARGETS.discoveryMs, result);
    expect(result.median).toBeLessThan(TARGETS.discoveryMs);
  });

  describe('a repository with 5,000 commits, branches and merges', () => {
    let fixture: ChangesFixture;

    beforeAll(async () => {
      const dir = sandbox.path('history', 'project');
      mkdirSync(dir, { recursive: true });
      sandbox.git(dir, 'init');
      const built = historyStream(5_000);
      fastImport(sandbox, dir, built.stream);
      sandbox.git(dir, 'checkout', '--force', 'main');
      expect(Number(sandbox.git(dir, 'rev-list', '--count', '--all'))).toBe(built.commits);
      expect(built.merges).toBeGreaterThan(30);
      fixture = await createChangesFixture({ existingDir: dir, sandbox });
    });

    it('reads, parses and lays out the first page of 200 commits in under 1 second', async () => {
      const graph = new GraphService(fixture.store);
      const result = await measure(async () => {
        const session = graph.open(fixture.repo.id, { scope: 'all', pageSize: 200, main: 'main' });
        const rows = await session.loadNext();
        expect(rows).toHaveLength(200);
        expect(session.ended).toBe(false);
      });
      report('first history page (200 of 5,000 commits)', TARGETS.historyPageMs, result);
      expect(result.median).toBeLessThan(TARGETS.historyPageMs);
    });
  });

  describe('a repository with about 2,000 tracked files, some changed and some new', () => {
    let fixture: ChangesFixture;

    beforeAll(async () => {
      const dir = sandbox.path('large', 'project');
      mkdirSync(dir, { recursive: true });
      sandbox.git(dir, 'init');
      const files: [string, string][] = Array.from({ length: 2_000 }, (_, index) => [`folder-${index % 40}/sub-${index % 7}/note-${index}.md`, `Note ${index}\n`.repeat(20)]);
      fastImport(sandbox, dir, importCommit('refs/heads/main', 1, 1_700_000_000, 'A large vault', { files }));
      sandbox.git(dir, 'checkout', '--force', 'main');
      // Some files changed, a few staged, some new.
      for (let index = 0; index < 100; index++) writeFileSync(join(dir, files[index * 20]?.[0] ?? ''), `Changed ${index}\n`);
      for (let index = 0; index < 60; index++) {
        mkdirSync(join(dir, 'new-notes', `group-${index % 6}`), { recursive: true });
        writeFileSync(join(dir, 'new-notes', `group-${index % 6}`, `new-${index}.md`), 'new\n');
      }
      sandbox.git(dir, 'add', '--', files[0]?.[0] ?? '', files[20]?.[0] ?? '');
      expect(Number(sandbox.git(dir, 'ls-files').split('\n').length)).toBe(2_000);
      fixture = await createChangesFixture({ existingDir: dir, sandbox });
    });

    it('reads the status in under 500 milliseconds', async () => {
      const result = await measure(async () => {
        const status = await fixture.status();
        expect((status?.staged.length ?? 0) + (status?.unstaged.length ?? 0)).toBeGreaterThanOrEqual(160);
      });
      report('status of 2,000 files (100 changed, 60 new)', TARGETS.statusMs, result);
      expect(result.median).toBeLessThan(TARGETS.statusMs);
    });
  });
});
