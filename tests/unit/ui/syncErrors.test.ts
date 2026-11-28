import { describe, expect, it } from 'vitest';

import { GitError, type GitErrorKind } from '../../../src/core/git/errors';
import { SyncBlockedError } from '../../../src/core/services/SyncService';
import { describeSyncError, tidyGitOutput } from '../../../src/ui/syncErrors';

/** The sentence the user sees for each kind of failure (functional plan 8, technical plan 3.2). */
const MESSAGES: readonly (readonly [GitErrorKind, string])[] = [
  ['auth', 'Git could not log in to the remote. Check your git credentials outside Obsidian.'],
  ['nonFastForward', 'Someone else pushed first. Pull, then push again.'],
  ['noUpstream', 'This branch is not on the shared copy yet. Push it first, then you can pull.'],
  ['noRemote', 'Multi Git could not find the shared copy "origin". Check that the remote exists and that its address is right.'],
  ['timeout', 'The shared copy did not answer in time. Check your internet connection and try again.'],
  ['network', 'Multi Git could not reach the shared copy. Check your internet connection and try again.'],
  ['conflict', 'The pull brought changes you need to decide on.'],
  ['dirtyTree', 'Commit or park your changes first.'],
  ['notARepo', 'This folder is not a git repository any more.'],
  ['gitMissing', 'Git could not be started. Check the git program in the settings.'],
  [
    'identity',
    'Git does not know who you are yet, so it cannot save this as a commit. Set your name (user.name) and your email address (user.email) in your git settings outside Obsidian, then try again. For example, in a terminal: git config --global user.name "Your name" and git config --global user.email "you@example.com"',
  ],
  ['unknown', 'Git could not finish this. Choose Show details to read what git said.'],
];

describe('describeSyncError', () => {
  it.each(MESSAGES)('tells a failure of kind %s in plain words', (kind, message) => {
    const description = describeSyncError(new GitError(kind, 'raw text', ['push', 'origin', 'main']), { remote: 'origin' });

    expect(description.message).toBe(message);
  });

  it('never shows git\'s own words as the message, and keeps them for "Show details"', () => {
    const stderr = "To example.test:team/repo.git\n ! [rejected]        main -> main (non-fast-forward)\nerror: failed to push some refs to 'example.test:team/repo.git'\n";

    const description = describeSyncError(new GitError('nonFastForward', stderr, ['push', 'origin', 'main']), { remote: 'origin' });

    expect(description.message).not.toContain('rejected');
    expect(description.nonFastForward).toBe(true);
    expect(description.details).toEqual({
      summary: 'Someone else pushed first. Pull, then push again.',
      command: 'git push origin main',
      output: stderr.trim(),
    });
  });

  it('names the remote that was not found', () => {
    expect(describeSyncError(new GitError('noRemote', "No such remote 'upstream'"), { remote: 'upstream' }).message).toContain('"upstream"');
  });

  it('explains a push that cannot start, without details', () => {
    expect(describeSyncError(new SyncBlockedError('detached'), { remote: 'origin' })).toEqual({
      message: 'You are not on a branch. Switch to a branch first.',
      details: null,
      nonFastForward: false,
    });
    expect(describeSyncError(new SyncBlockedError('noCommits'), { remote: 'origin' }).message).toBe('Make your first commit before you push.');
    expect(describeSyncError(new SyncBlockedError('missing'), { remote: 'origin' }).message).toBe('That branch was not found on this computer.');
  });

  it('handles an error that is not from git: a generic sentence and the text of the error as details', () => {
    const description = describeSyncError(new Error('disk on fire'), { remote: 'origin' });

    expect(description.message).toBe('Git could not finish this. Choose Show details to read what git said.');
    expect(description.details).toMatchObject({ command: null, output: 'disk on fire' });
  });
});

describe('tidyGitOutput', () => {
  it('drops the progress that git rewrites in place, and keeps the finished steps and the real message', () => {
    const raw =
      'Enumerating objects: 5, done.\r\nCounting objects:  20% (1/5)\rCounting objects: 100% (5/5), done.\n' +
      'Writing objects:  33% (1/3)\rWriting objects: 100% (3/3), 250 bytes | 250.00 KiB/s, done.\n' +
      "To example.test:team/repo.git\n ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs to 'example.test:team/repo.git'\n";

    expect(tidyGitOutput(raw)).toBe(
      [
        'Enumerating objects: 5, done.',
        'Counting objects: 100% (5/5), done.',
        'Writing objects: 100% (3/3), 250 bytes | 250.00 KiB/s, done.',
        'To example.test:team/repo.git',
        ' ! [rejected]        main -> main (fetch first)',
        "error: failed to push some refs to 'example.test:team/repo.git'",
      ].join('\n'),
    );
  });

  it('leaves text without progress as it is, apart from the white space around it', () => {
    expect(tidyGitOutput('fatal: not a git repository\n')).toBe('fatal: not a git repository');
    expect(tidyGitOutput('')).toBe('');
  });
});
