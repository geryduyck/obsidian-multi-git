import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { conflictsOf } from '../../../src/core/conflicts/parseConflicts';
import { ResolutionModel } from '../../../src/core/conflicts/ResolutionModel';
import { ConflictsRemainError, EditedAfterResolvingError, FileChangedError, NotConflictedError, NothingWaitingError, OutsideOperationError } from '../../../src/core/services/ConflictService';
import type { PullUi } from '../../../src/core/services/PullFlow';
import { type GuardChoice, SwitchBlockedError } from '../../../src/core/services/SwitchFlow';
import { commit, read, stashCount } from '../../helpers/branchHelpers';
import { createChangesFixture } from '../../helpers/changesFixture';
import { createSyncFixture, type SyncFixture, until } from '../../helpers/syncFixture';

const ID = 'project';
const MARKERS = /^(<{7}|={7}|>{7}|\|{7})/m;

/** Twenty lines, so that changes to lines 2, 10 and 18 are three separate conflict sections. */
const BASE_LINES = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
const withChanges = (prefix: string, ...numbers: number[]): string =>
  `${BASE_LINES.map((line, i) => (numbers.includes(i + 1) ? `${prefix} ${line}` : line)).join('\n')}\n`;

/** A user who answers the dialog about uncommitted changes with `choices`. */
function user(choices: GuardChoice[] = []): PullUi {
  return {
    guard: () => Promise.resolve(choices.shift() ?? 'cancel'),
    commitFirst: () => Promise.resolve(false),
  };
}

/**
 * Both sides changed `notes.md`: I committed my version, the colleague pushed theirs, and my pull stopped on a conflict.
 * With `lines` the file has twenty lines and each side changed lines 2, 10 and 18 (three sections).
 */
async function pullConflict(options: { sections?: 1 | 3; parkedChoice?: GuardChoice } = {}): Promise<SyncFixture> {
  const f = await createSyncFixture();
  const three = options.sections === 3;
  f.colleaguePush('notes.md', three ? `${BASE_LINES.join('\n')}\n` : 'one\ntwo\nthree\n');
  await f.sync.pull(ID);
  commit(f, 'notes.md', three ? withChanges('mine', 2, 10, 18) : 'one\nMY two\nthree\n', 'My change');
  f.colleaguePush('notes.md', three ? withChanges('their', 2, 10, 18) : 'one\nTHEIR two\nthree\n', 'Their change');
  const outcome = await f.pullFlow.run(ID, user());
  expect(outcome).toMatchObject({ status: 'conflict', files: ['notes.md'] });
  return f;
}

type Repo = { git(...args: string[]): string };
const parentsOfHead = (f: Repo): string[] => f.git('rev-list', '--parents', '-n', '1', 'HEAD').split(' ').slice(1);
const status = (f: Repo): string => f.git('status', '--porcelain');

describe('ConflictService: a pull that stops on a conflict (functional plan 10.1, 10.2)', () => {
  it('announces the pull to the store: where it came from, what the sides are called, the files', async () => {
    const f = await pullConflict();

    expect(f.store.getMergeState(ID)).toMatchObject({ context: 'pull', mineLabel: 'main', theirsLabel: 'origin/main', source: 'started', files: ['notes.md'] });
    expect(await f.conflicts.list(ID)).toEqual([{ path: 'notes.md', code: 'UU', kind: 'bothModified', keeper: null }]);
  });

  it('reads the file as sections: one conflict, mine against theirs, with the text around it', async () => {
    const f = await pullConflict();

    const data = await f.conflicts.load(ID, 'notes.md');

    expect(data.mode).toBe('sections');
    if (data.mode !== 'sections') return;
    const [section] = conflictsOf(data.segments);
    expect(section).toMatchObject({ mine: 'MY two\n', theirs: 'THEIR two\n' });
    expect(data.segments[0]).toEqual({ kind: 'text', text: 'one\n' });
  });

  it('"Keep mine" for the whole file, then Finish: a merge commit with my line, a clean message, nothing left to do', async () => {
    const f = await pullConflict();
    const mine = f.git('rev-parse', 'HEAD');

    await f.conflicts.resolveWhole(ID, 'notes.md', 'mine');
    expect(read(f, 'notes.md')).toBe('one\nMY two\nthree\n');
    expect(f.git('diff', '--name-only', '--diff-filter=U')).toBe('');
    const result = await f.conflicts.finish(ID);

    expect(result).toMatchObject({ kind: 'merge', followUp: null, followUpError: null });
    expect(parentsOfHead(f)).toEqual([mine, f.remoteBranch('main')]);
    expect(read(f, 'notes.md')).toBe('one\nMY two\nthree\n');
    expect(f.git('log', '-1', '--format=%B')).toMatch(/^Merge branch 'main' of /);
    expect(f.git('log', '-1', '--format=%B')).not.toContain('Conflicts');
    expect(f.git('log', '-1', '--format=%B')).not.toContain('#');
    expect(status(f)).toBe('');
    expect(f.store.getMergeState(ID)).toBeNull();
    expect(f.store.getState(ID)?.mergeInProgress).toBe(false);
  });

  it('"Use theirs" for the whole file, then Finish: the merge commit has the remote line', async () => {
    const f = await pullConflict();

    await f.conflicts.resolveWhole(ID, 'notes.md', 'theirs');
    await f.conflicts.finish(ID);

    expect(read(f, 'notes.md')).toBe('one\nTHEIR two\nthree\n');
    expect(parentsOfHead(f)).toHaveLength(2);
  });

  it('settles three sections one by one: the saved file has no markers and is staged, and Finish makes the merge commit', async () => {
    const f = await pullConflict({ sections: 3 });
    const data = await f.conflicts.load(ID, 'notes.md');
    if (data.mode !== 'sections') throw new Error('expected sections');
    const model = new ResolutionModel(data.segments);
    expect(model.total).toBe(3);

    model.decide(0, { kind: 'mine' });
    model.decide(1, { kind: 'theirs' });
    model.decide(2, { kind: 'both' });
    await f.conflicts.saveResolved(ID, 'notes.md', model.build());

    const saved = read(f, 'notes.md') ?? '';
    expect(saved).not.toMatch(MARKERS);
    expect(saved).toContain('mine line 2\n');
    expect(saved).toContain('their line 10\n');
    expect(saved).toContain('mine line 18\ntheir line 18\n');
    expect(f.writes).toEqual(['notes.md']);
    expect(f.git('diff', '--name-only', '--diff-filter=U')).toBe('');
    expect(f.git('diff', '--cached', '--name-only')).toContain('notes.md');
    expect(f.flushed.length).toBeGreaterThan(0);

    await f.conflicts.finish(ID);
    expect(parentsOfHead(f)).toHaveLength(2);
    expect(read(f, 'notes.md')).toBe(saved);
  });

  it('finishes with the message the user wrote, and with the prefilled one when it was not changed', async () => {
    const f = await pullConflict();
    expect(await f.conflicts.defaultMessage(ID)).toMatch(/^Merge branch 'main' of /);

    await f.conflicts.resolveWhole(ID, 'notes.md', 'theirs');
    await f.conflicts.finish(ID, { message: 'Brought in the changes of the team' });

    expect(f.git('log', '-1', '--format=%s')).toBe('Brought in the changes of the team');
  });

  it('refuses to finish while a file still needs a decision', async () => {
    const f = await pullConflict();
    const before = f.git('rev-parse', 'HEAD');

    await expect(f.conflicts.finish(ID)).rejects.toBeInstanceOf(ConflictsRemainError);

    expect(f.git('rev-parse', 'HEAD')).toBe(before);
    expect(f.store.getMergeState(ID)).not.toBeNull();
  });

  it('Cancel merge: the repository is back to its state before the pull (same HEAD, same file, no merge)', async () => {
    const f = await pullConflict();
    const head = f.git('rev-parse', 'HEAD');

    const result = await f.conflicts.cancel(ID);

    expect(result).toMatchObject({ kind: 'merge', followUp: null });
    expect(f.git('rev-parse', 'HEAD')).toBe(head);
    expect(read(f, 'notes.md')).toBe('one\nMY two\nthree\n');
    expect(status(f)).toBe('');
    expect(() => f.git('rev-parse', '-q', '--verify', 'MERGE_HEAD')).toThrow();
    expect(f.store.getMergeState(ID)).toBeNull();
    expect(f.store.getState(ID)?.mergeInProgress).toBe(false);
  });

  it('has nothing to finish or cancel when no merge waits', async () => {
    const f = await createSyncFixture();

    await expect(f.conflicts.finish(ID)).rejects.toBeInstanceOf(NothingWaitingError);
    await expect(f.conflicts.cancel(ID)).rejects.toBeInstanceOf(NothingWaitingError);
  });

  it('refuses to settle a file that is not in conflict, and writes nothing', async () => {
    const f = await pullConflict();

    await expect(f.conflicts.saveResolved(ID, 'README.md', 'x\n')).rejects.toBeInstanceOf(NotConflictedError);
    await expect(f.conflicts.resolveWhole(ID, 'README.md', 'mine')).rejects.toBeInstanceOf(NotConflictedError);

    expect(f.writes).toEqual([]);
    expect(read(f, 'README.md')).toBe('# Fixture project\n');
  });

  it('knows whether a file is in conflict', async () => {
    const f = await pullConflict();

    expect(await f.conflicts.isConflicted(ID, 'notes.md')).toBe(true);
    expect(await f.conflicts.isConflicted(ID, 'README.md')).toBe(false);
  });

  it('handles file names with spaces, brackets, stars and accents', async () => {
    const f = await createSyncFixture();
    const names = ['notes/my note [1].md', 'star *.md', 'é ü.md'];
    for (const name of names) f.colleaguePush(name, 'base\n');
    await f.sync.pull(ID);
    for (const name of names) commit(f, name, 'mine\n');
    for (const name of names) f.colleaguePush(name, 'theirs\n');
    await f.pullFlow.run(ID, user());
    expect((await f.conflicts.list(ID)).map((file) => file.path).sort()).toEqual([...names].sort());

    await f.conflicts.resolveWhole(ID, names[0] ?? '', 'theirs');
    const data = await f.conflicts.load(ID, names[1] ?? '');
    if (data.mode !== 'sections') throw new Error('expected sections');
    await f.conflicts.saveResolved(ID, names[1] ?? '', 'both\n');
    await f.conflicts.resolveWhole(ID, names[2] ?? '', 'mine');
    await f.conflicts.finish(ID);

    expect(read(f, names[0] ?? '')).toBe('theirs\n');
    expect(read(f, names[1] ?? '')).toBe('both\n');
    expect(read(f, names[2] ?? '')).toBe('mine\n');
  });
});

describe('ConflictService: a file that was deleted on one side (functional plan 10.3)', () => {
  /** `deleter` removed `doc.md` while the other side changed it. */
  async function deleteAndChange(deleter: 'me' | 'colleague'): Promise<SyncFixture> {
    const f = await createSyncFixture();
    f.colleaguePush('doc.md', 'one\ntwo\nthree\n');
    await f.sync.pull(ID);
    if (deleter === 'me') {
      f.git('rm', 'doc.md');
      f.git('commit', '-m', 'I removed doc.md');
      f.colleaguePush('doc.md', 'one\nTWO changed\nthree\n');
    } else {
      commit(f, 'doc.md', 'one\nMY two\nthree\n');
      f.collab.sandbox.git(f.collab.author.dir, 'rm', 'doc.md');
      f.collab.sandbox.git(f.collab.author.dir, 'commit', '-m', 'They removed doc.md');
      f.collab.sandbox.git(f.collab.author.dir, 'push', 'origin', 'HEAD');
    }
    await f.pullFlow.run(ID, user());
    return f;
  }

  it('deleted by me, changed by them: the file is "keep the file" with their version, or "delete the file"', async () => {
    const keep = await deleteAndChange('me');
    expect(await keep.conflicts.list(ID)).toEqual([{ path: 'doc.md', code: 'DU', kind: 'deletedByUs', keeper: 'theirs' }]);
    expect((await keep.conflicts.load(ID, 'doc.md')).mode).toBe('oneSided');
    await keep.conflicts.resolveWhole(ID, 'doc.md', 'theirs');
    expect(read(keep, 'doc.md')).toBe('one\nTWO changed\nthree\n');
    await keep.conflicts.finish(ID);
    expect(parentsOfHead(keep)).toHaveLength(2);
    expect(read(keep, 'doc.md')).toBe('one\nTWO changed\nthree\n');

    const remove = await deleteAndChange('me');
    await remove.conflicts.resolveWhole(ID, 'doc.md', 'mine');
    expect(read(remove, 'doc.md')).toBeNull();
    await remove.conflicts.finish(ID);
    expect(read(remove, 'doc.md')).toBeNull();
    expect(remove.git('ls-files', 'doc.md')).toBe('');
  });

  it('changed by me, deleted by them: keep my version, or delete the file', async () => {
    const keep = await deleteAndChange('colleague');
    expect(await keep.conflicts.list(ID)).toEqual([{ path: 'doc.md', code: 'UD', kind: 'deletedByThem', keeper: 'mine' }]);
    await keep.conflicts.resolveWhole(ID, 'doc.md', 'mine');
    expect(read(keep, 'doc.md')).toBe('one\nMY two\nthree\n');
    await keep.conflicts.finish(ID);
    expect(keep.git('ls-files', 'doc.md')).toBe('doc.md');

    const remove = await deleteAndChange('colleague');
    await remove.conflicts.resolveWhole(ID, 'doc.md', 'theirs');
    expect(read(remove, 'doc.md')).toBeNull();
    await remove.conflicts.finish(ID);
    expect(remove.git('ls-files', 'doc.md')).toBe('');
  });

  it('gives the versions of the file that still exists, for the preview', async () => {
    const f = await deleteAndChange('me');

    const versions = await f.conflicts.getVersions(ID, 'doc.md');

    expect(versions.mine).toBeNull();
    expect(Buffer.from(versions.theirs ?? new Uint8Array()).toString('utf8')).toBe('one\nTWO changed\nthree\n');
  });
});

describe('ConflictService: both sides added the same file, and files that are not text (functional plan 10.3)', () => {
  it('both added: a normal conflict with sections, settled by keeping both', async () => {
    const f = await createSyncFixture();
    commit(f, 'new.md', 'mine\n');
    f.colleaguePush('new.md', 'theirs\n');
    await f.pullFlow.run(ID, user());

    expect(await f.conflicts.list(ID)).toEqual([{ path: 'new.md', code: 'AA', kind: 'bothAdded', keeper: null }]);
    const data = await f.conflicts.load(ID, 'new.md');
    if (data.mode !== 'sections') throw new Error('expected sections');
    const model = new ResolutionModel(data.segments);
    model.decideAll('mine');
    model.decide(0, { kind: 'both' });
    await f.conflicts.saveResolved(ID, 'new.md', model.build());
    await f.conflicts.finish(ID);

    expect(read(f, 'new.md')).toBe('mine\ntheirs\n');
  });

  /** Bytes that are not valid text: a NUL byte and values above 127. */
  const bytes = (tail: number[]): Buffer => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, ...tail]);

  function commitBinary(f: SyncFixture, dir: string, content: Buffer): void {
    writeFileSync(join(dir, 'image.png'), content);
    f.collab.sandbox.git(dir, 'add', '--', 'image.png');
    f.collab.sandbox.git(dir, 'commit', '-m', 'Change the picture');
  }

  async function binaryConflict(): Promise<SyncFixture> {
    const f = await createSyncFixture();
    commitBinary(f, f.collab.author.dir, bytes([1]));
    f.collab.sandbox.git(f.collab.author.dir, 'push', 'origin', 'HEAD');
    await f.sync.pull(ID);
    commitBinary(f, f.dir, bytes([2, 0xc3, 0x28]));
    commitBinary(f, f.collab.author.dir, bytes([3, 0xe2, 0x82]));
    f.collab.sandbox.git(f.collab.author.dir, 'push', 'origin', 'HEAD');
    await f.pullFlow.run(ID, user());
    return f;
  }

  it('a binary file is a whole-file choice: its kind is "binary" and both versions come back byte for byte', async () => {
    const f = await binaryConflict();

    const [file] = await f.conflicts.list(ID);
    expect(file).toMatchObject({ path: 'image.png', kind: 'binary', keeper: null });
    expect(await f.conflicts.load(ID, 'image.png')).toMatchObject({ mode: 'whole', reason: 'binary' });
    const versions = await f.conflicts.getVersions(ID, 'image.png');
    expect(Buffer.from(versions.mine ?? [])).toEqual(bytes([2, 0xc3, 0x28]));
    expect(Buffer.from(versions.theirs ?? [])).toEqual(bytes([3, 0xe2, 0x82]));
  });

  it('settles a binary file with one whole version, "Keep mine" or "Use theirs", unchanged byte for byte', async () => {
    const mine = await binaryConflict();
    await mine.conflicts.resolveWhole(ID, 'image.png', 'mine');
    expect(readFileSync(join(mine.dir, 'image.png'))).toEqual(bytes([2, 0xc3, 0x28]));
    await mine.conflicts.finish(ID);

    const theirs = await binaryConflict();
    await theirs.conflicts.resolveWhole(ID, 'image.png', 'theirs');
    expect(readFileSync(join(theirs.dir, 'image.png'))).toEqual(bytes([3, 0xe2, 0x82]));
    await theirs.conflicts.finish(ID);
    expect(parentsOfHead(theirs)).toHaveLength(2);
  });
});

describe('ConflictService: files the sections cannot be read from', () => {
  it('a file whose markers were damaged cannot be read in sections: whole-file choice', async () => {
    const f = await pullConflict();
    writeFileSync(join(f.dir, 'notes.md'), 'one\n<<<<<<< HEAD\nMY two\n=======\nTHEIR two\nthree\n');

    expect(await f.conflicts.load(ID, 'notes.md')).toMatchObject({ mode: 'whole', reason: 'unparseable' });
    await f.conflicts.resolveWhole(ID, 'notes.md', 'theirs');
    expect(read(f, 'notes.md')).toBe('one\nTHEIR two\nthree\n');
  });

  it('a file that the user already fixed by hand has no sections left and can simply be marked resolved', async () => {
    const f = await pullConflict();
    writeFileSync(join(f.dir, 'notes.md'), 'one\nmy own words\nthree\n');

    const data = await f.conflicts.load(ID, 'notes.md');

    expect(data.mode).toBe('sections');
    if (data.mode !== 'sections') return;
    expect(conflictsOf(data.segments)).toHaveLength(0);
    await f.conflicts.saveResolved(ID, 'notes.md', data.text);
    expect(f.git('diff', '--name-only', '--diff-filter=U')).toBe('');
  });

  it('F11: saving never overwrites a file that changed after its sections were read: nothing is written, and reading it again then saving keeps the edit', async () => {
    const f = await pullConflict({ sections: 3 });
    const data = await f.conflicts.load(ID, 'notes.md');
    if (data.mode !== 'sections') throw new Error('expected sections');
    const model = new ResolutionModel(data.segments);
    model.decideAll('mine');
    // The note is edited in the editor (or a sync changes it) while the resolver is open.
    const edited = `${data.text}An extra line that was typed in the editor\n`;
    writeFileSync(join(f.dir, 'notes.md'), edited);

    await expect(f.conflicts.saveResolved(ID, 'notes.md', model.build(), { loadedText: data.text })).rejects.toBeInstanceOf(FileChangedError);

    expect(read(f, 'notes.md')).toBe(edited);
    expect(f.writes).toEqual([]);
    expect(f.git('diff', '--name-only', '--diff-filter=U')).toBe('notes.md');

    // After reading the file again the same decisions can be saved, and the edit is part of the result.
    const again = await f.conflicts.load(ID, 'notes.md');
    if (again.mode !== 'sections') throw new Error('expected sections');
    const next = new ResolutionModel(again.segments);
    next.inherit(model.snapshot());
    expect(next.complete).toBe(true);
    await f.conflicts.saveResolved(ID, 'notes.md', next.build(), { loadedText: again.text });
    expect(read(f, 'notes.md')).toContain('An extra line that was typed in the editor\n');
    expect(read(f, 'notes.md')).not.toMatch(MARKERS);
    expect(f.git('diff', '--name-only', '--diff-filter=U')).toBe('');
  });

  it('a file where git chose a version and wrote no markers (a "binary" merge setting) is a whole-file choice', async () => {
    const f = await createSyncFixture();
    f.colleaguePush('.gitattributes', 'data.txt merge=binary\n');
    f.colleaguePush('data.txt', 'base\n');
    await f.sync.pull(ID);
    commit(f, 'data.txt', 'mine\n');
    f.colleaguePush('data.txt', 'theirs\n');
    await f.pullFlow.run(ID, user());

    expect(await f.conflicts.load(ID, 'data.txt')).toMatchObject({ mode: 'whole', reason: 'noMarkers' });
    await f.conflicts.resolveWhole(ID, 'data.txt', 'theirs');
    expect(read(f, 'data.txt')).toBe('theirs\n');
  });
});

describe('ConflictService: restoring parked changes that clash (functional plan 7.3, technical plan 3.5)', () => {
  /** README, a new file in a new folder and a staged new file are parked; then README changes on the branch and the restore clashes. */
  async function clashingRestore() {
    const f = await createChangesFixture();
    await f.store.refreshSelected();
    f.write('README.md', '# parked version\n');
    f.write('new-folder/inner.md', 'a new file\n');
    f.write('staged-new.md', 'staged\n');
    f.git('add', 'staged-new.md');
    await f.parked.park(ID, 'main');
    commit(f, 'README.md', '# committed since\n');
    const result = await f.parked.restore(ID, 'main');
    expect(result.status).toBe('conflict');
    return f;
  }

  it('starts its own merge state: mine is the branch as committed, theirs is the parked changes', async () => {
    const f = await clashingRestore();

    expect(f.store.getMergeState(ID)).toMatchObject({ context: 'parkedRestore', mineLabel: 'main', source: 'started', files: ['README.md'] });
    expect(f.store.getState(ID)?.mergeInProgress).toBe(false);
    const data = await f.conflicts.load(ID, 'README.md');
    if (data.mode !== 'sections') throw new Error('expected sections');
    expect(conflictsOf(data.segments)[0]).toMatchObject({ mine: '# committed since\n', theirs: '# parked version\n' });
  });

  it('Finish: the parked changes are normal uncommitted changes again, and the parked copy is gone', async () => {
    const f = await clashingRestore();

    await f.conflicts.resolveWhole(ID, 'README.md', 'theirs');
    const result = await f.conflicts.finish(ID);

    expect(result).toEqual({ kind: 'parkedRestore', branch: 'main' });
    expect(read(f, 'README.md')).toBe('# parked version\n');
    expect(status(f).split('\n')).toContain(' M README.md');
    expect(status(f)).not.toContain('UU');
    expect(read(f, 'new-folder/inner.md')).toBe('a new file\n');
    expect(stashCount(f)).toBe(0);
    expect(f.store.getMergeState(ID)).toBeNull();
    expect(f.store.getState(ID)?.parkedRestore).toBeNull();
    expect(f.store.getState(ID)?.parked).toEqual([]);
  });

  it('Finish with a section by section result keeps the text the user decided on', async () => {
    const f = await clashingRestore();
    const data = await f.conflicts.load(ID, 'README.md');
    if (data.mode !== 'sections') throw new Error('expected sections');
    const model = new ResolutionModel(data.segments);
    model.decide(0, { kind: 'both' });
    await f.conflicts.saveResolved(ID, 'README.md', model.build());

    await f.conflicts.finish(ID);

    expect(read(f, 'README.md')).toBe('# committed since\n# parked version\n');
    expect(stashCount(f)).toBe(0);
  });

  it('will not finish while a file still needs a decision', async () => {
    const f = await clashingRestore();

    await expect(f.conflicts.finish(ID)).rejects.toBeInstanceOf(ConflictsRemainError);

    expect(stashCount(f)).toBe(1);
  });

  it('Cancel: a clean working tree, the new files that came with the parked changes removed, the changes stay parked', async () => {
    const f = await clashingRestore();
    expect(read(f, 'new-folder/inner.md')).toBe('a new file\n');

    const result = await f.conflicts.cancel(ID);

    expect(result).toEqual({ kind: 'parkedRestore', branch: 'main', removed: ['new-folder/inner.md'] });
    expect(status(f)).toBe('');
    expect(read(f, 'README.md')).toBe('# committed since\n');
    expect(read(f, 'new-folder/inner.md')).toBeNull();
    expect(existsSync(join(f.dir, 'new-folder'))).toBe(false);
    expect(read(f, 'staged-new.md')).toBeNull();
    expect(stashCount(f)).toBe(1);
    expect(f.git('stash', 'list')).toContain('multi-git:park:main');
    expect(f.store.getMergeState(ID)).toBeNull();
    expect(f.store.getState(ID)?.parked.map((entry) => entry.branch)).toEqual(['main']);
  });

  it('keeps the branch from changing until the restore is finished or cancelled, even when every file is decided', async () => {
    const f = await clashingRestore();
    f.git('branch', 'other');
    await f.conflicts.resolveWhole(ID, 'README.md', 'theirs');
    expect(f.store.getState(ID)?.status?.conflicted).toEqual([]);
    const ui = { guard: () => Promise.resolve('park' as const), commitFirst: () => Promise.resolve(false) };

    await expect(f.switchFlow.run(ID, { type: 'local', name: 'other' }, ui)).rejects.toBeInstanceOf(SwitchBlockedError);

    await f.conflicts.finish(ID);
    expect(await f.switchFlow.run(ID, { type: 'local', name: 'other' }, ui)).toMatchObject({ status: 'switched' });
  });

  it('after a cancel the parked changes can be restored again later', async () => {
    const f = await clashingRestore();
    await f.conflicts.cancel(ID);

    const again = await f.parked.restore(ID, 'main');

    expect(again.status).toBe('conflict');
    expect(read(f, 'new-folder/inner.md')).toBe('a new file\n');
  });

  it('after a restart (nothing remembered) the clash is found again from the parked copy of the branch', async () => {
    const f = await clashingRestore();
    f.store.clearMergeState(ID);
    expect(f.store.getMergeState(ID)).toBeNull();

    await f.store.refreshStatus(ID);
    await until(() => f.store.getMergeState(ID)?.context === 'parkedRestore', 'the parked restore to be found');

    expect(f.store.getMergeState(ID)).toMatchObject({ context: 'parkedRestore', source: 'detected', mineLabel: 'main' });
    expect(f.store.getState(ID)?.parkedRestore).toMatchObject({ branch: 'main', files: ['README.md'] });
    await f.conflicts.resolveWhole(ID, 'README.md', 'mine');
    // Multi Git did not bring the parked copy back in this session, so Finish never drops it (see M2).
    expect(await f.conflicts.finish(ID)).toEqual({ kind: 'parkedRestore', branch: 'main', stashKept: true });
    expect(stashCount(f)).toBe(1);
  });

  it('M2: a restore that was only found afterwards never drops the parked copy: a stranded copy and a `stash pop` of the user\'s own stash in a terminal', async () => {
    const f = await createChangesFixture();
    await f.store.refreshSelected();
    commit(f, 'a.md', 'base\n');
    commit(f, 'p.md', 'base\n');
    // The copy that Multi Git parked for main holds a.md and p.md, and was never brought back (it is stranded).
    f.write('a.md', 'parked a\n');
    f.write('p.md', 'parked p\n');
    await f.parked.park(ID, 'main');
    // The user has a stash of their own, made in a terminal, and pops it onto a newer a.md: it stops on a conflict in a.md.
    f.write('a.md', 'from my own stash\n');
    f.git('stash', 'push', '-m', 'my own stash');
    commit(f, 'a.md', 'newer on the branch\n');
    try {
      f.git('stash', 'pop');
    } catch {
      // The pop stops on the conflict, as the terminal would show.
    }
    await f.store.refreshStatus(ID);
    await until(() => f.store.getMergeState(ID)?.context === 'parkedRestore', 'the restore to be found');
    expect(f.store.getMergeState(ID)).toMatchObject({ context: 'parkedRestore', source: 'detected' });

    await f.conflicts.resolveWhole(ID, 'a.md', 'theirs');
    const result = await f.conflicts.finish(ID);

    expect(result).toEqual({ kind: 'parkedRestore', branch: 'main', stashKept: true });
    expect(f.git('stash', 'list')).toContain('multi-git:park:main');
    expect(f.store.getState(ID)?.parked.map((entry) => entry.branch)).toEqual(['main']);
    expect(status(f)).not.toContain('UU');
  });

  it('M3: a rename in the parked changes and a rename of the same file on the branch are still found as the restore after a restart', async () => {
    const f = await createChangesFixture();
    await f.store.refreshSelected();
    commit(f, 'old.md', 'line one\nline two\nline three\nline four\n');
    f.git('mv', 'old.md', 'new.md');
    await f.parked.park(ID, 'main');
    f.git('mv', 'old.md', 'other.md');
    f.git('commit', '-m', 'Rename old.md on the branch');
    expect(await f.parked.restore(ID, 'main')).toMatchObject({ status: 'conflict' });
    // After a restart nothing is remembered: the restore is worked out again from the parked copy.
    f.store.clearMergeState(ID);

    await f.store.refreshStatus(ID);
    await until(() => f.store.getMergeState(ID)?.context !== 'external', 'the restore to be found');

    expect(f.store.getMergeState(ID)).toMatchObject({ context: 'parkedRestore', source: 'detected' });
    expect(f.store.getState(ID)?.parkedRestore).toMatchObject({ branch: 'main' });
  });

  it('M1: cancelling the restore after a resolved file was edited again lists the file, and with consent takes the restore back: a clean tree, the changes stay parked', async () => {
    const f = await clashingRestore();
    await f.conflicts.resolveWhole(ID, 'README.md', 'theirs');
    // The settled file is changed once more: git refuses to take the restore back while that stands.
    writeFileSync(join(f.dir, 'README.md'), '# edited again\n');

    expect(await f.conflicts.editedAfterResolving(ID)).toEqual(['README.md']);
    await expect(f.conflicts.cancel(ID)).rejects.toBeInstanceOf(EditedAfterResolvingError);
    expect(read(f, 'README.md')).toBe('# edited again\n');
    expect(stashCount(f)).toBe(1);

    const result = await f.conflicts.cancel(ID, { discardEdits: true });

    expect(result).toMatchObject({ kind: 'parkedRestore', branch: 'main' });
    expect(status(f)).toBe('');
    expect(read(f, 'README.md')).toBe('# committed since\n');
    expect(stashCount(f)).toBe(1);
    expect(f.store.getMergeState(ID)).toBeNull();
  });
});

describe('ConflictService: a pull that parked the changes of the user first (the follow-up of M4)', () => {
  const FIVE = 'one\ntwo\nthree\nfour\nfive\n';

  /** My unsaved change to `notes.md` was parked for the pull, which then stopped on a conflict in README.md. */
  async function parkedPullConflict(options: { clash: boolean }): Promise<SyncFixture> {
    const f = await createSyncFixture();
    f.colleaguePush('notes.md', FIVE);
    await f.sync.pull(ID);
    f.write('notes.md', options.clash ? 'one\ntwo\nthree\nfour\nMY FIVE\n' : 'ONE\ntwo\nthree\nfour\nfive\n');
    commit(f, 'README.md', '# My title\n');
    f.colleaguePush('notes.md', 'one\ntwo\nthree\nfour\nTHEIR FIVE\n');
    f.colleaguePush('README.md', '# Their title\n');
    const outcome = await f.pullFlow.run(ID, user(['park']));
    expect(outcome).toMatchObject({ status: 'conflict', parkedFrom: 'main' });
    expect(stashCount(f)).toBe(1);
    return f;
  }

  it('Finish brings the parked changes of the branch back', async () => {
    const f = await parkedPullConflict({ clash: false });

    await f.conflicts.resolveWhole(ID, 'README.md', 'theirs');
    const result = await f.conflicts.finish(ID);

    expect(result).toMatchObject({ kind: 'merge', followUpError: null, followUp: { restore: { branch: 'main', result: { status: 'restored' } } } });
    expect(parentsOfHead(f)).toHaveLength(2);
    expect(read(f, 'notes.md')).toBe('ONE\ntwo\nthree\nfour\nTHEIR FIVE\n');
    expect(stashCount(f)).toBe(0);
    expect(f.store.getMergeState(ID)).toBeNull();
  });

  it('when the parked changes clash again after the merge, the restore flow starts', async () => {
    const f = await parkedPullConflict({ clash: true });

    await f.conflicts.resolveWhole(ID, 'README.md', 'theirs');
    const result = await f.conflicts.finish(ID);

    expect(result).toMatchObject({ kind: 'merge', followUp: { restore: { branch: 'main', result: { status: 'conflict', files: ['notes.md'] } } } });
    expect(parentsOfHead(f)).toHaveLength(2);
    expect(f.store.getMergeState(ID)).toMatchObject({ context: 'parkedRestore', mineLabel: 'main', files: ['notes.md'] });
    expect(stashCount(f)).toBe(1);

    await f.conflicts.resolveWhole(ID, 'notes.md', 'theirs');
    expect(await f.conflicts.finish(ID)).toEqual({ kind: 'parkedRestore', branch: 'main' });
    expect(read(f, 'notes.md')).toBe('one\ntwo\nthree\nfour\nMY FIVE\n');
    expect(stashCount(f)).toBe(0);
  });

  it('Cancel merge undoes the pull and also brings the parked changes back, so nothing of the user is missing', async () => {
    const f = await parkedPullConflict({ clash: false });
    const before = f.git('rev-parse', 'HEAD');

    const result = await f.conflicts.cancel(ID);

    expect(result).toMatchObject({ kind: 'merge', followUp: { restore: { branch: 'main', result: { status: 'restored' } } } });
    expect(f.git('rev-parse', 'HEAD')).toBe(before);
    expect(read(f, 'notes.md')).toBe('ONE\ntwo\nthree\nfour\nfive\n');
    expect(read(f, 'README.md')).toBe('# My title\n');
    expect(stashCount(f)).toBe(0);
  });
});

describe('ConflictService: a merge that was started outside Multi Git (functional plan 15)', () => {
  async function terminalMerge() {
    const f = await createChangesFixture();
    await f.store.refreshSelected();
    f.git('switch', '-c', 'feature/intro');
    commit(f, 'README.md', '# feature title\n');
    f.git('switch', 'main');
    commit(f, 'README.md', '# main title\n');
    try {
      f.git('merge', 'feature/intro');
    } catch {
      // The merge stops on the conflict, as the user's terminal would show.
    }
    await f.store.refreshStatus(ID);
    return f;
  }

  it('shows up with sensible labels: the current branch against the branch the merge brings in', async () => {
    const f = await terminalMerge();
    await until(() => f.store.getMergeState(ID)?.theirsLabel === 'feature/intro', 'the merge to be recognised');

    expect(f.store.getMergeState(ID)).toMatchObject({ context: 'external', mineLabel: 'main', theirsLabel: 'feature/intro', source: 'detected', files: ['README.md'] });
    expect(f.store.getState(ID)?.mergeInProgress).toBe(true);
  });

  it('is found when the window gets the focus again, although a merge that stops on conflicts does not move HEAD', async () => {
    const f = await createChangesFixture();
    await f.store.refreshSelected();
    f.git('switch', '-c', 'feature/intro');
    commit(f, 'README.md', '# feature title\n');
    f.git('switch', 'main');
    commit(f, 'README.md', '# main title\n');
    await f.store.refreshStatus(ID);
    expect(f.store.getMergeState(ID)).toBeNull();
    try {
      f.git('merge', 'feature/intro');
    } catch {
      // The merge stops on the conflict, in a terminal.
    }

    expect(await f.store.refreshIfHeadChanged(ID)).toBe(true);
    await until(() => f.store.getMergeState(ID)?.theirsLabel === 'feature/intro', 'the merge to be recognised');

    expect(f.store.getState(ID)?.mergeInProgress).toBe(true);
    expect(await f.store.refreshIfHeadChanged(ID)).toBe(false);
  });

  it('can be finished and cancelled like any other merge', async () => {
    const finished = await terminalMerge();
    await finished.conflicts.resolveWhole(ID, 'README.md', 'theirs');
    expect(await finished.conflicts.defaultMessage(ID)).toBe("Merge branch 'feature/intro'");
    await finished.conflicts.finish(ID);
    expect(parentsOfHead(finished)).toHaveLength(2);
    expect(read(finished, 'README.md')).toBe('# feature title\n');

    const cancelled = await terminalMerge();
    const head = cancelled.git('rev-parse', 'HEAD');
    await cancelled.conflicts.cancel(ID);
    expect(cancelled.git('rev-parse', 'HEAD')).toBe(head);
    expect(read(cancelled, 'README.md')).toBe('# main title\n');
  });

  /** `README.md` differs between main and `other`, so picking the commit of `other` onto main stops on a conflict. */
  async function mainAndOther() {
    const f = await createChangesFixture();
    await f.store.refreshSelected();
    f.git('switch', '-c', 'other');
    const picked = commit(f, 'README.md', '# other title\n');
    f.git('switch', 'main');
    commit(f, 'README.md', '# main title\n');
    return { f, picked };
  }
  const recognised = (f: Awaited<ReturnType<typeof mainAndOther>>['f']): Promise<void> =>
    until(() => f.store.getMergeState(ID)?.source === 'detected' && f.store.getMergeState(ID)?.context !== 'external', 'the operation to be recognised');

  it('a conflict of another kind of operation (a cherry-pick) is only shown: it has no name for the other side and nothing can be chosen', async () => {
    const { f, picked } = await mainAndOther();
    try {
      f.git('cherry-pick', picked);
    } catch {
      // The cherry-pick stops on the conflict.
    }
    await f.store.refreshStatus(ID);
    await recognised(f);

    expect(f.store.getMergeState(ID)).toMatchObject({ context: 'otherOperation', theirsLabel: null });
    expect(await f.conflicts.list(ID)).toEqual([{ path: 'README.md', code: 'UU', kind: 'bothModified', keeper: null }]);
  });

  it('F5: parked changes of the branch are not taken for the cause of a conflict that a cherry-pick from a terminal made, so finishing it elsewhere leaves them parked', async () => {
    const { f, picked } = await mainAndOther();
    // The parked changes hold README.md, the very file that is in conflict later: only the cherry-pick itself says they are not the cause.
    f.write('README.md', '# parked version\n');
    await f.parked.park(ID, 'main');
    expect(stashCount(f)).toBe(1);
    try {
      f.git('cherry-pick', picked);
    } catch {
      // The cherry-pick stops on the conflict.
    }
    await f.store.refreshStatus(ID);
    await recognised(f);

    expect(f.store.getMergeState(ID)?.context).toBe('otherOperation');
    expect(f.store.getState(ID)?.parkedRestore).toBeNull();
    // What the banner would do for a restore: settle the file, then Finish, which drops the parked copy. Neither is possible here.
    await expect(f.conflicts.resolveWhole(ID, 'README.md', 'theirs')).rejects.toBeInstanceOf(OutsideOperationError);
    await expect(f.conflicts.finish(ID)).rejects.toBeInstanceOf(OutsideOperationError);

    // The user finishes the cherry-pick where it was started.
    f.write('README.md', '# both titles\n');
    f.git('add', '--', 'README.md');
    f.git('-c', 'core.editor=true', 'cherry-pick', '--continue');
    await f.store.refreshStatus(ID);

    expect(stashCount(f)).toBe(1);
    expect(f.git('stash', 'list')).toContain('multi-git:park:main');
    expect(f.store.getMergeState(ID)).toBeNull();
  });

  it('F13: a conflict of a history rewrite from a terminal (where "mine" and "theirs" swap) is only shown: no side can be chosen, saved, finished or cancelled', async () => {
    const f = await createChangesFixture();
    await f.store.refreshSelected();
    f.git('switch', '-c', 'feature');
    commit(f, 'README.md', '# feature title\n');
    f.git('switch', 'main');
    commit(f, 'README.md', '# main title\n');
    f.git('switch', 'feature');
    try {
      f.git('rebase', 'main');
    } catch {
      // The rewrite stops on the conflict, as the terminal would show.
    }
    await f.store.refreshStatus(ID);
    await until(() => f.store.getMergeState(ID)?.context === 'otherOperation', 'the operation to be recognised');
    const before = read(f, 'README.md');

    expect(f.store.getMergeState(ID)).toMatchObject({ context: 'otherOperation', source: 'detected', files: ['README.md'] });
    await expect(f.conflicts.resolveWhole(ID, 'README.md', 'mine')).rejects.toBeInstanceOf(OutsideOperationError);
    await expect(f.conflicts.resolveWhole(ID, 'README.md', 'theirs')).rejects.toBeInstanceOf(OutsideOperationError);
    await expect(f.conflicts.saveResolved(ID, 'README.md', '# anything\n')).rejects.toBeInstanceOf(OutsideOperationError);
    await expect(f.conflicts.finish(ID)).rejects.toBeInstanceOf(OutsideOperationError);
    await expect(f.conflicts.cancel(ID)).rejects.toBeInstanceOf(OutsideOperationError);

    expect(read(f, 'README.md')).toBe(before);
    expect(status(f)).toContain('UU README.md');
    expect(existsSync(join(f.dir, '.git', 'rebase-merge')) || existsSync(join(f.dir, '.git', 'rebase-apply'))).toBe(true);
  });
});
