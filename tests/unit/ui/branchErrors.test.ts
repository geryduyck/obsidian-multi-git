import { describe, expect, it } from 'vitest';

import { GitError } from '../../../src/core/git/errors';
import { InvalidBranchNameError } from '../../../src/core/services/branchName';
import { BranchProtectedError, UnusableBranchNameError } from '../../../src/core/services/BranchService';
import { SwitchBlockedError } from '../../../src/core/services/SwitchFlow';
import { describeBranchError, describeNameProblem, describeRestoreFailure, olderParkedNotice } from '../../../src/ui/branchErrors';

describe('plain-language branch errors', () => {
  it('explains every kind of invalid name', () => {
    expect(describeNameProblem({ code: 'spaces' })).toContain('cannot contain spaces');
    expect(describeNameProblem({ code: 'badCharacters', characters: ['~', '?'] })).toBe('A branch name cannot contain "~", "?".');
    expect(describeNameProblem({ code: 'exists', name: 'x' })).toBe('A branch called "x" already exists.');
    expect(describeNameProblem({ code: 'invalid' })).toContain('Git does not accept this name');
    expect(describeNameProblem({ code: 'containsExisting', name: 'a/b' })).toContain('"a/b"');
  });

  it('turns the errors of the branch service into sentences', () => {
    expect(describeBranchError(new InvalidBranchNameError({ code: 'empty' }))).toBe('Give the branch a name.');
    expect(describeBranchError(new BranchProtectedError('default', 'main'))).toBe('main is the main branch: it cannot be deleted or renamed.');
    expect(describeBranchError(new BranchProtectedError('current', 'x'))).toBe('You are on x. Switch to another branch first, then delete it.');
    expect(describeBranchError(new UnusableBranchNameError('-x'))).toContain('"-x" cannot be used');
    expect(describeBranchError(new SwitchBlockedError())).toContain('Finish the merge or resolve the conflicts');
  });

  it('says "clash" for changes that stand in the way, and shows the first line of anything else', () => {
    expect(describeBranchError(new GitError('dirtyTree', 'error: Your local changes would be overwritten'))).toContain('clash');
    expect(describeBranchError(new GitError('conflict', 'CONFLICT'))).toContain('clash');
    expect(describeBranchError(new GitError('unknown', 'fatal: something odd\nsecond line'))).toBe('fatal: something odd');
    expect(describeBranchError('plain text')).toBe('plain text');
  });

  it('names the files that stand in the way of parked changes, with the next step, and says what git said otherwise', () => {
    expect(describeRestoreFailure({ message: 'x', clash: ['a.md'] })).toBe(
      'This new file in your parked changes already exists here: a.md. First move or delete it and commit that change, so it is not parked again. Then switch to another branch and back to bring your changes back.',
    );
    expect(describeRestoreFailure({ message: 'x', clash: ['a.md', 'b.md', 'c.md', 'd.md', 'e.md', 'f.md', 'g.md'] })).toContain('a.md, b.md, c.md, d.md, e.md and 2 more. First move or delete them and commit that change, so they are not parked again');
    expect(describeRestoreFailure({ message: 'Your local changes would be overwritten by merge: a.md.' })).toBe('Your local changes would be overwritten by merge: a.md.');
  });

  it('mentions earlier parked changes of the branch that are still waiting, and only then', () => {
    expect(olderParkedNotice('main', { status: 'restored', withIndex: true })).toBeNull();
    expect(olderParkedNotice('main', { status: 'none' })).toBeNull();
    expect(olderParkedNotice('main', { status: 'restored', withIndex: true, older: 1 })).toContain('earlier set of parked changes on main. It is still parked');
    expect(olderParkedNotice('main', { status: 'restored', withIndex: false, older: 2 })).toContain('2 earlier sets of parked changes on main. They are still parked');
  });
});
