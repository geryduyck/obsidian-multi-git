import { describe, expect, it } from 'vitest';

import { BranchColourService } from '../../../src/core/services/BranchColourService';

const PALETTE = ['#111111', '#222222', '#333333'];

function create(palette: readonly string[] = PALETTE, defaultBranch: string | null = 'main') {
  const stored: Record<string, Record<string, string>> = {};
  const changes: string[] = [];
  const service = new BranchColourService({
    storage: {
      read: (repoId) => stored[repoId] ?? {},
      write: (repoId, colours) => {
        stored[repoId] = colours;
      },
    },
    getPalette: () => palette,
    getDefaultBranch: () => defaultBranch,
    onChange: (repoId) => changes.push(repoId),
  });
  return { service, stored, changes };
}

describe('BranchColourService (functional plan 7.5)', () => {
  it('main has no colour of its own: it always shows the neutral colour, even when one was stored', () => {
    const { service, stored } = create();
    stored.repo = { main: '#abcdef' };

    expect(service.colourOf('repo', 'main')).toBeNull();
    service.setColour('repo', 'main', '#123456');
    expect(stored.repo).toEqual({ main: '#abcdef' });
  });

  it('gives every new branch the next unused palette colour, in order', () => {
    const { service, stored } = create();

    service.sync('repo', { local: ['main', 'a', 'b'], remote: [], defaultBranch: 'main' });
    expect(stored.repo).toEqual({ a: '#111111', b: '#222222' });

    service.sync('repo', { local: ['main', 'a', 'b', 'c'], remote: [], defaultBranch: 'main' });
    expect(service.colourOf('repo', 'c')).toBe('#333333');
    expect(service.nextColour('repo')).toBe('#111111');
  });

  it('keeps a colour stable: listing the same branches again changes nothing and reports no change', () => {
    const { service, changes } = create();
    service.sync('repo', { local: ['main', 'a', 'b'], remote: [], defaultBranch: 'main' });
    const before = service.colourOf('repo', 'a');
    changes.length = 0;

    expect(service.sync('repo', { local: ['main', 'b', 'a'], remote: [], defaultBranch: 'main' })).toBe(false);
    expect(service.colourOf('repo', 'a')).toBe(before);
    expect(changes).toEqual([]);
  });

  it('suggests the colour nobody uses, and when all are in use the one that is used least', () => {
    const { service, stored } = create();
    stored.repo = { a: '#111111', b: '#222222' };
    expect(service.nextColour('repo')).toBe('#333333');

    stored.repo = { a: '#111111', b: '#222222', c: '#333333', d: '#111111' };
    expect(service.nextColour('repo')).toBe('#222222');
  });

  it('lets the user override the colour of a branch, and tells the screens', () => {
    const { service, changes } = create();
    service.sync('repo', { local: ['main', 'a'], remote: [], defaultBranch: 'main' });
    changes.length = 0;

    service.setColour('repo', 'a', '#abcdef');

    expect(service.colourOf('repo', 'a')).toBe('#abcdef');
    expect(changes).toEqual(['repo']);
    service.setColour('repo', 'a', '#abcdef');
    expect(changes).toEqual(['repo']);
  });

  it('gives a branch that existed before the plugin a colour the first time it is listed', () => {
    const { service } = create();
    expect(service.colourOf('repo', 'old-branch')).toBeNull();

    service.sync('repo', { local: ['main', 'old-branch'], remote: [], defaultBranch: 'main' });

    expect(service.colourOf('repo', 'old-branch')).toBe('#111111');
  });

  it('a remote branch shows the colour of the local branch with the same name', () => {
    const { service } = create();
    service.sync('repo', { local: ['main', 'feature/x'], remote: ['feature/x', 'main'], defaultBranch: 'main' });

    expect(service.colourOfRemote('repo', 'origin/feature/x')).toBe(service.colourOf('repo', 'feature/x'));
    expect(service.colourOfRemote('repo', 'origin/main')).toBeNull();
  });

  it('a remote branch without a local one gets a palette colour that does not change', () => {
    const { service, stored } = create();

    const first = service.colourOfRemote('repo', 'origin/only-remote');

    expect(PALETTE).toContain(first);
    expect(service.colourOfRemote('repo', 'upstream/only-remote')).toBe(first);
    expect(stored.repo).toBeUndefined();
  });

  it('forgets the colours of branches that are gone, the next time the branches are listed', () => {
    const { service, stored } = create();
    service.sync('repo', { local: ['main', 'a', 'b'], remote: [], defaultBranch: 'main' });

    service.sync('repo', { local: ['main', 'b'], remote: [], defaultBranch: 'main' });

    expect(Object.keys(stored.repo ?? {})).toEqual(['b']);
  });

  it('keeps the colour of a branch that only exists on the remote, so it is the same once it is checked out', () => {
    const { service, stored } = create();
    stored.repo = { 'on-remote': '#222222' };

    service.sync('repo', { local: ['main'], remote: ['on-remote'], defaultBranch: 'main' });

    expect(stored.repo).toEqual({ 'on-remote': '#222222' });
  });

  it('moves the colour with a renamed branch', () => {
    const { service } = create();
    service.sync('repo', { local: ['main', 'a'], remote: [], defaultBranch: 'main' });
    const colour = service.colourOf('repo', 'a');

    service.renameBranch('repo', 'a', 'b');

    expect(service.colourOf('repo', 'b')).toBe(colour);
    expect(service.colourOf('repo', 'a')).toBeNull();
  });

  it('keeps colours per repository', () => {
    const { service } = create();
    service.sync('one', { local: ['main', 'a'], remote: [], defaultBranch: 'main' });
    service.sync('two', { local: ['main', 'b'], remote: [], defaultBranch: 'main' });

    expect(service.colourOf('one', 'a')).toBe('#111111');
    expect(service.colourOf('two', 'b')).toBe('#111111');
    expect(service.colourOf('one', 'b')).toBeNull();
  });

  it('copes with an empty palette: no colours, no crash', () => {
    const { service } = create([]);

    service.sync('repo', { local: ['main', 'a'], remote: [], defaultBranch: 'main' });

    expect(service.colourOf('repo', 'a')).toBeNull();
    expect(service.nextColour('repo')).toBeNull();
    expect(service.colourOfRemote('repo', 'origin/a')).toBeNull();
  });
});
