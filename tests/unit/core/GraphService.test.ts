import { describe, expect, it } from 'vitest';

import { GraphService, GraphSession } from '../../../src/core/services/GraphService';
import { type ChangesFixture, createChangesFixture } from '../../helpers/changesFixture';
import { commitFile } from '../../helpers/gitFixtures';
import { addCommit, buildBranchyHistory, mergeBranches } from '../../helpers/graphFixture';

const ID = 'project';

async function readAll(session: GraphSession): Promise<string[]> {
  while (!session.ended) await session.loadNext();
  return session.rows.map((row) => row.commit.sha);
}

describe('GraphService against real git', () => {
  describe('paging', () => {
    it('reads a repository with more commits than the page size page by page, with no duplicates and no gaps', async () => {
      const f = await createChangesFixture();
      for (let index = 1; index <= 24; index++) addCommit(f, `commit-${index}`);
      const service = new GraphService(f.store);
      const session = service.open(ID, { scope: 'all', pageSize: 10, main: 'main' });

      const sizes: number[] = [];
      while (!session.ended) sizes.push((await session.loadNext()).length);

      expect(sizes).toEqual([10, 10, 5]);
      const shas = session.rows.map((row) => row.commit.sha);
      expect(new Set(shas).size).toBe(shas.length);
      expect(shas).toEqual(f.git('rev-list', '--topo-order', '--all').split('\n'));
      expect(await session.loadNext()).toEqual([]);
    });

    it('knows the history ended when it ends exactly at the end of a page, without reading an empty page', async () => {
      const f = await createChangesFixture();
      for (let index = 1; index <= 19; index++) addCommit(f, `commit-${index}`);
      const service = new GraphService(f.store);
      const session = service.open(ID, { scope: 'all', pageSize: 10, main: 'main' });

      await session.loadNext();
      expect(session.ended).toBe(false);
      await session.loadNext();

      expect(session.rows).toHaveLength(20);
      expect(session.ended).toBe(true);
    });

    it('lays out the pages so that the rows are those of one single read, also when the page boundary falls inside a branch', async () => {
      const f = await createChangesFixture();
      buildBranchyHistory(f);
      const service = new GraphService(f.store);

      const whole = service.open(ID, { scope: 'all', pageSize: 100, main: 'main' });
      await whole.loadNext();
      for (const pageSize of [1, 3, 5, 7]) {
        const paged = service.open(ID, { scope: 'all', pageSize, main: 'main' });
        await readAll(paged);
        expect(paged.rows, `page size ${pageSize}`).toEqual(whole.rows);
      }
    });

    it('shares one read between calls that overlap, and can try again after a failure', async () => {
      let reads = 0;
      let failing = true;
      const session = new GraphSession(
        () => {
          reads += 1;
          return failing ? Promise.reject(new Error('git failed')) : Promise.resolve([]);
        },
        { pageSize: 5, main: null },
      );

      const [a, b] = [session.loadNext(), session.loadNext()];
      await expect(a).rejects.toThrow('git failed');
      await expect(b).rejects.toThrow('git failed');
      expect(reads).toBe(1);
      expect(session.ended).toBe(false);

      failing = false;
      await expect(session.loadNext()).resolves.toEqual([]);
      expect(session.ended).toBe(true);
    });
  });

  describe('what is listed', () => {
    it('lists all branches by default and only the commits that lead to HEAD for "Current branch only"', async () => {
      const f = await createChangesFixture();
      const base = f.git('rev-parse', 'HEAD');
      f.git('switch', '-c', 'feature/x');
      const onFeature = addCommit(f, 'feature-work');
      f.git('switch', 'main');
      const onMain = addCommit(f, 'main-work');
      const service = new GraphService(f.store);

      const all = await readAll(service.open(ID, { scope: 'all', pageSize: 50, main: 'main' }));
      const current = await readAll(service.open(ID, { scope: 'current', pageSize: 50, main: 'main' }));

      expect(new Set(all)).toEqual(new Set([onFeature, onMain, base]));
      expect(current).toEqual([onMain, base]);
      f.git('switch', 'feature/x');
      expect(await readAll(service.open(ID, { scope: 'current', pageSize: 50, main: 'main' }))).toEqual([onFeature, base]);
    });

    it('does not list the stash: parked changes are no history', async () => {
      const f = await createChangesFixture();
      f.write('README.md', '# Project\nunfinished\n');
      f.git('stash', 'push', '-m', 'multi-git:park:main');
      expect(f.git('log', '--all', '--format=%H').split('\n').length).toBeGreaterThan(1);
      const service = new GraphService(f.store);

      const shas = await readAll(service.open(ID, { scope: 'all', pageSize: 50, main: 'main' }));

      expect(shas).toEqual([f.git('rev-parse', 'HEAD')]);
    });

    it('lists the branch HEAD is on, other branches, remote branches and tags with the commits they point at', async () => {
      const f = await createChangesFixture();
      buildBranchyHistory(f);
      f.git('switch', 'feature/b');
      const service = new GraphService(f.store);

      const session = service.open(ID, { scope: 'all', pageSize: 50, main: 'main' });
      await session.loadNext();
      const refsOf = (subject: string) => session.rows.find((row) => row.commit.subject === subject)?.commit.refs;

      expect(refsOf('b-1')).toMatchObject({ head: true, headBranch: 'feature/b', local: ['feature/b'] });
      expect(refsOf('Octopus merge')).toMatchObject({ head: false, local: ['main'], remote: [{ remote: 'origin', name: 'main' }], tags: ['v2'] });
      expect(refsOf('Merge feature/a')?.tags).toEqual(['v1']);
      expect(refsOf('orphan-root')?.local).toEqual(['orphan']);
    });

    it('shows a detached HEAD, and "Current branch only" follows it', async () => {
      const f = await createChangesFixture();
      const first = f.git('rev-parse', 'HEAD');
      addCommit(f, 'second');
      f.git('switch', '--detach', first);
      const service = new GraphService(f.store);

      const all = service.open(ID, { scope: 'all', pageSize: 50, main: 'main' });
      await all.loadNext();
      const current = service.open(ID, { scope: 'current', pageSize: 50, main: 'main' });
      await current.loadNext();

      expect(all.rows.find((row) => row.commit.sha === first)?.commit.refs).toMatchObject({ head: true, headBranch: null });
      expect(current.rows.map((row) => row.commit.sha)).toEqual([first]);
    });

    it('reads commits whose messages have odd characters, author names with quotes and several lines', async () => {
      const f = await createChangesFixture();
      f.write('odd.md', 'odd\n');
      f.git('add', '--', 'odd.md');
      f.git('-c', 'user.name=Zoë "Z" O\'Brien', 'commit', '-m', 'Fix "quotes", \'single\', café 日本語 %s %H 100% \\ done', '-m', 'Body\nwith lines');
      const service = new GraphService(f.store);

      const session = service.open(ID, { scope: 'all', pageSize: 5, main: 'main' });
      await session.loadNext();
      const row = session.rows[0];

      expect(row?.commit.subject).toBe('Fix "quotes", \'single\', café 日本語 %s %H 100% \\ done');
      expect(row?.commit.authorName).toBe('Zoë "Z" O\'Brien');
      expect(row?.commit.parents).toHaveLength(1);
    });

    it('recognises review notes by their trailer, whatever the other commits look like', async () => {
      const f = await createChangesFixture();
      addCommit(f, 'work');
      f.git(
        'commit',
        '--allow-empty',
        '-m',
        'Changes requested',
        '-m',
        'Please fix the title\nand the date',
        '-m',
        'Multi-Git-Review: changes-requested\nMulti-Git-Reviewer: Rob Reviewer <rob.reviewer@example.test>',
      );
      f.git('commit', '--allow-empty', '-m', 'Approved', '-m', 'Multi-Git-Review: approved\nMulti-Git-Reviewer: Rob Reviewer <rob.reviewer@example.test>');
      f.git('commit', '--allow-empty', '-m', 'Not a note', '-m', 'It mentions Multi-Git-Review: approved in a sentence');
      const service = new GraphService(f.store);

      const session = service.open(ID, { scope: 'all', pageSize: 50, main: 'main' });
      await session.loadNext();

      expect(session.rows.map((row) => [row.commit.subject, row.commit.review])).toEqual([
        ['Not a note', null],
        ['Approved', 'approved'],
        ['Changes requested', 'changes-requested'],
        ['work', null],
        ['Initial commit', null],
      ]);
    });

    it('lists nothing for a repository without commits, and does not fail', async () => {
      const f = await createChangesFixture({ commits: false });
      const service = new GraphService(f.store);

      const session = service.open(ID, { scope: 'all', pageSize: 50, main: 'main' });

      expect(await session.loadNext()).toEqual([]);
      expect(session.ended).toBe(true);
    });

    it('only reads: no command takes the queue or runs as a changing command', async () => {
      const log: string[] = [];
      const f = await createChangesFixture({ log });
      addCommit(f, 'work');
      const before = log.length;
      const service = new GraphService(f.store);

      const session = service.open(ID, { scope: 'all', pageSize: 50, main: 'main' });
      await session.loadNext();
      const row = session.rows[0];
      await service.details(ID, row?.commit.sha ?? '');
      await service.files(ID, { sha: row?.commit.sha ?? '', parents: row?.commit.parents ?? [] });

      const used = log.slice(before);
      expect(used.length).toBe(3);
      expect(used.every((line) => line.startsWith('read: '))).toBe(true);
      expect(f.store.context(ID)?.queue.busy).toBe(false);
    });
  });

  describe('details of a commit', () => {
    it('reads the full message, the author and the date, and the parents', async () => {
      const f = await createChangesFixture();
      f.write('x.md', 'x\n');
      f.git('add', '--', 'x.md');
      f.git('commit', '-m', 'Add the intro', '-m', 'First paragraph.\n\nSecond paragraph with "quotes" and %s.\n- a list');
      const sha = f.git('rev-parse', 'HEAD');
      const service = new GraphService(f.store);

      const details = await service.details(ID, sha);

      expect(details).toMatchObject({
        sha,
        parents: [f.git('rev-parse', 'HEAD~1')],
        authorName: 'Test Person',
        authorEmail: 'test.person@example.test',
        subject: 'Add the intro',
        body: 'First paragraph.\n\nSecond paragraph with "quotes" and %s.\n- a list',
        review: null,
      });
      expect(details.at).toBe(Number(f.git('log', '-1', '--format=%at')));
    });

    it('reads a root commit without parents', async () => {
      const f = await createChangesFixture();

      const details = await new GraphService(f.store).details(ID, f.git('rev-parse', 'HEAD'));

      expect(details.parents).toEqual([]);
      expect(details.subject).toBe('Initial commit');
      expect(details.body).toBe('');
    });

    it('reads a review note with what the reviewer wrote, without the trailers, and who wrote it', async () => {
      const f = await createChangesFixture();
      f.git(
        'commit',
        '--allow-empty',
        '-m',
        'Changes requested',
        '-m',
        'Please fix the title',
        '-m',
        'Multi-Git-Review: changes-requested\nMulti-Git-Reviewer: Rob Reviewer <rob.reviewer@example.test>',
      );

      const details = await new GraphService(f.store).details(ID, f.git('rev-parse', 'HEAD'));

      expect(details.body).toBe('Please fix the title');
      expect(details.review).toEqual({ status: 'changes-requested', by: 'Rob Reviewer' });
    });

    it('accepts an abbreviated commit id and refuses anything that is not one', async () => {
      const f = await createChangesFixture();
      const sha = f.git('rev-parse', 'HEAD');
      const service = new GraphService(f.store);

      expect((await service.details(ID, sha.slice(0, 7))).sha).toBe(sha);
      await expect(service.details(ID, '--output=/tmp/nope')).rejects.toThrow('not a commit id');
      await expect(service.details(ID, 'main')).rejects.toThrow('not a commit id');
      await expect(service.files(ID, { sha: '-x', parents: [] })).rejects.toThrow('not a commit id');
      await expect(service.details('unknown', sha)).rejects.toThrow('Unknown repository');
    });
  });

  describe('the files of a commit', () => {
    async function filesOf(f: ChangesFixture, rev = 'HEAD') {
      const service = new GraphService(f.store);
      const sha = f.git('rev-parse', rev);
      const details = await service.details(ID, sha);
      return service.files(ID, { sha, parents: details.parents });
    }

    it('lists added, modified and deleted files, also in folders and with spaces and accents in the name', async () => {
      const f = await createChangesFixture();
      commitFile(f.sandbox, f.dir, 'notes/é file.md', 'one\n', 'Add');
      commitFile(f.sandbox, f.dir, 'old.md', 'old\n', 'Add old');
      f.write('README.md', '# Project\nchanged\n');
      f.write('notes/é file.md', 'two\n');
      f.git('rm', '-q', '--', 'old.md');
      f.git('add', '-A');
      f.git('commit', '-m', 'Change things');

      const { files, base, merge } = await filesOf(f);

      expect(merge).toBe(false);
      expect(base).toBe(f.git('rev-parse', 'HEAD~1'));
      expect(files).toEqual([
        { path: 'README.md', originalPath: null, kind: 'modified' },
        { path: 'notes/é file.md', originalPath: null, kind: 'modified' },
        { path: 'old.md', originalPath: null, kind: 'deleted' },
      ]);
    });

    it('reports a rename with its old name', async () => {
      const f = await createChangesFixture();
      commitFile(f.sandbox, f.dir, 'draft.md', '# A longer draft\nwith several lines\nthat stay the same\n', 'Add draft');
      f.git('mv', 'draft.md', 'final plan.md');
      f.git('commit', '-m', 'Rename the draft');

      const { files } = await filesOf(f);

      expect(files).toEqual([{ path: 'final plan.md', originalPath: 'draft.md', kind: 'renamed' }]);
    });

    it('lists every file of a root commit as added, with nothing to compare it with', async () => {
      const f = await createChangesFixture();

      const { files, base } = await filesOf(f);

      expect(base).toBeNull();
      expect(files).toEqual([{ path: 'README.md', originalPath: null, kind: 'added' }]);
    });

    it('compares a merge with its first parent: only what the merged branch brought', async () => {
      const f = await createChangesFixture();
      f.git('switch', '-c', 'feature/x');
      addCommit(f, 'from-feature');
      f.git('switch', 'main');
      addCommit(f, 'from-main');
      const mergeSha = mergeBranches(f, 'Merge feature/x', 'feature/x');

      const { files, base, merge } = await filesOf(f);

      expect(merge).toBe(true);
      expect(base).toBe(f.git('rev-parse', `${mergeSha}^1`));
      expect(files).toEqual([{ path: 'from-feature.md', originalPath: null, kind: 'added' }]);
    });

    it('lists no files for an empty commit, such as a review note', async () => {
      const f = await createChangesFixture();
      f.git('commit', '--allow-empty', '-m', 'Approved', '-m', 'Multi-Git-Review: approved');

      expect((await filesOf(f)).files).toEqual([]);
    });
  });
});
