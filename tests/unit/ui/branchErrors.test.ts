import { describe, expect, it } from 'vitest';

import { GitError } from '../../../src/core/git/errors';
import { InvalidBranchNameError } from '../../../src/core/services/branchName';
import { BranchProtectedError, UnusableBranchNameError } from '../../../src/core/services/BranchService';
import { SwitchBlockedError } from '../../../src/core/services/SwitchFlow';
import { describeBranchError, describeNameProblem } from '../../../src/ui/branchErrors';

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
});
