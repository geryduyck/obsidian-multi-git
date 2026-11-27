import { describe, expect, it } from 'vitest';

import type { FileChange } from '../../../src/core/repo/types';
import { buildTree, flattenTree, splitPath } from '../../../src/ui/sidebar/changeTree';
import { diffRequestFor } from '../../../src/ui/sidebar/diffRequests';

const file = (path: string, kind: FileChange['kind'] = 'modified', originalPath: string | null = null): FileChange => ({ path, originalPath, kind });

describe('splitPath', () => {
  it('splits the folder from the file name', () => {
    expect(splitPath('notes/ideas/plan.md')).toEqual({ dir: 'notes/ideas', name: 'plan.md' });
    expect(splitPath('plan.md')).toEqual({ dir: '', name: 'plan.md' });
  });
});

describe('buildTree and flattenTree', () => {
  const describeRows = (rows: ReturnType<typeof flattenTree>): string[] =>
    rows.map(({ node, depth }) => `${'  '.repeat(depth)}${node.kind === 'folder' ? `${node.name}/` : node.name}`);

  it('puts folders first, sorts by name and indents the content of folders', () => {
    const tree = buildTree([file('z.md'), file('docs/b.md'), file('docs/a.md'), file('docs/guides/x.md'), file('docs/guides/y.md'), file('a.md')]);

    expect(describeRows(flattenTree(tree, new Set()))).toEqual(['docs/', '  guides/', '    x.md', '    y.md', '  a.md', '  b.md', 'a.md', 'z.md']);
  });

  it('joins a chain of folders that only hold one folder', () => {
    const tree = buildTree([file('clients/acme/notes/one.md'), file('clients/acme/notes/two.md'), file('readme.md')]);

    expect(describeRows(flattenTree(tree, new Set()))).toEqual(['clients/acme/notes/', '  one.md', '  two.md', 'readme.md']);
    expect(tree[0]).toMatchObject({ kind: 'folder', path: 'clients/acme/notes' });
  });

  it('does not join a folder that also holds files, and keeps names with spaces and unicode', () => {
    const tree = buildTree([file('my notes/a b.md'), file('my notes/ünï/c.md')]);

    expect(describeRows(flattenTree(tree, new Set()))).toEqual(['my notes/', '  ünï/', '    c.md', '  a b.md']);
  });

  it('leaves out the content of collapsed folders, by path', () => {
    const tree = buildTree([file('docs/a.md'), file('docs/guides/x.md'), file('top.md')]);

    expect(describeRows(flattenTree(tree, new Set(['docs/guides'])))).toEqual(['docs/', '  guides/', '  a.md', 'top.md']);
    expect(describeRows(flattenTree(tree, new Set(['docs'])))).toEqual(['docs/', 'top.md']);
  });

  it('sorts numbers naturally', () => {
    const tree = buildTree([file('note 10.md'), file('note 2.md')]);

    expect(describeRows(flattenTree(tree, new Set()))).toEqual(['note 2.md', 'note 10.md']);
  });
});

describe('diffRequestFor: what a click on a row compares', () => {
  const normal = { noCommits: false };

  it('unstaged row: the last commit against the working copy', () => {
    const request = diffRequestFor('repo', file('notes/a.md'), 'unstaged', normal);

    expect(request).toMatchObject({
      repoId: 'repo',
      path: 'notes/a.md',
      left: { kind: 'revision', rev: 'HEAD', label: 'Last commit' },
      right: { kind: 'worktree', label: 'Working copy' },
    });
  });

  it('staged row: the last commit against the staged version', () => {
    const request = diffRequestFor('repo', file('notes/a.md'), 'staged', normal);

    expect(request).toMatchObject({ left: { kind: 'revision', rev: 'HEAD' }, right: { kind: 'index', label: 'Staged version' } });
  });

  it('a new file (untracked or added) has an empty left side', () => {
    expect(diffRequestFor('r', file('n.md', 'untracked'), 'unstaged', normal)).toMatchObject({ left: { kind: 'empty', label: 'Nothing (new file)' }, right: { kind: 'worktree' } });
    expect(diffRequestFor('r', file('n.md', 'added'), 'staged', normal)).toMatchObject({ left: { kind: 'empty' }, right: { kind: 'index' } });
  });

  it('a deleted file has an empty right side', () => {
    expect(diffRequestFor('r', file('d.md', 'deleted'), 'unstaged', normal)).toMatchObject({ left: { kind: 'revision' }, right: { kind: 'empty', label: 'Nothing (file deleted)' } });
    expect(diffRequestFor('r', file('d.md', 'deleted'), 'staged', normal)).toMatchObject({ right: { kind: 'empty' } });
  });

  it('a renamed file is compared with the file under its old name', () => {
    const request = diffRequestFor('r', file('new.md', 'renamed', 'old.md'), 'staged', normal);

    expect(request.left).toEqual({ kind: 'revision', rev: 'HEAD', label: 'Last commit', path: 'old.md' });
    expect(request.path).toBe('new.md');
  });

  it('before the first commit there is nothing to compare with', () => {
    const request = diffRequestFor('r', file('a.md', 'modified'), 'unstaged', { noCommits: true });

    expect(request.left).toEqual({ kind: 'empty', label: 'Nothing (no commits yet)' });
  });
});
