import { describe, expect, it } from 'vitest';

import { findBranchNameProblem } from '../../../src/core/services/branchName';

describe('branch name validation', () => {
  it.each([
    ['feature/intro', null],
    ['intro-notes', null],
    ['release-1.2', null],
    ['ünï/日本語', null],
    ['a', null],
    ['', 'empty'],
    ['has space', 'spaces'],
    ['tab\tname', 'spaces'],
    ['a..b', 'doubleDot'],
    ['a@{b', 'atBrace'],
    ['@', 'onlyAt'],
    ['HEAD', 'reserved'],
    ['-start', 'startsWithDash'],
    ['/start', 'startsWithSlash'],
    ['end/', 'endsWithSlash'],
    ['a//b', 'doubleSlash'],
    ['end.', 'endsWithDot'],
    ['name.lock', 'endsWithLock'],
    ['a/name.lock/b', 'endsWithLock'],
    ['a/.hidden', 'partStartsWithDot'],
    ['.hidden', 'partStartsWithDot'],
    ['a~b', 'badCharacters'],
    ['a^b', 'badCharacters'],
    ['a:b', 'badCharacters'],
    ['a?b', 'badCharacters'],
    ['a*b', 'badCharacters'],
    ['a[b', 'badCharacters'],
    ['a\\b', 'badCharacters'],
    ['a\u0001b', 'controlCharacters'],
  ])('%j: %s', (name, code) => {
    expect(findBranchNameProblem(name)?.code ?? null).toBe(code);
  });

  it('lists every forbidden character that is in the name', () => {
    expect(findBranchNameProblem('a~b?c*')).toEqual({ code: 'badCharacters', characters: ['~', '?', '*'] });
  });

  it('catches a name that is taken, also with other capitals', () => {
    expect(findBranchNameProblem('feature', ['main', 'feature'])).toEqual({ code: 'exists', name: 'feature' });
    expect(findBranchNameProblem('Feature', ['feature'])).toEqual({ code: 'exists', name: 'feature' });
    expect(findBranchNameProblem('other', ['main', 'feature'])).toBeNull();
  });

  it('catches a name that git cannot store next to an existing branch (a branch is a file, so it cannot also be a folder)', () => {
    expect(findBranchNameProblem('feature/intro', ['feature'])).toEqual({ code: 'insideExisting', name: 'feature' });
    expect(findBranchNameProblem('feature', ['feature/intro'])).toEqual({ code: 'containsExisting', name: 'feature/intro' });
    expect(findBranchNameProblem('feature2', ['feature'])).toBeNull();
  });
});
