import { describe, expect, it } from 'vitest';

import { classifyGitFailure, GitError, type GitErrorKind, toGitError } from '../../../src/core/git/errors';

/** Real messages git (with LC_ALL=C) and simple-git print, and the kind each one must map to. */
const TABLE: readonly (readonly [string, GitErrorKind, string])[] = [
  // auth
  ["fatal: Authentication failed for 'https://example.test/team/repo.git/'", 'auth', 'password rejected'],
  ["fatal: could not read Username for 'https://example.test': terminal prompts disabled", 'auth', 'prompts disabled'],
  ['git@example.test: Permission denied (publickey).\nfatal: Could not read from remote repository.', 'auth', 'ssh key rejected'],
  ['Host key verification failed.\nfatal: Could not read from remote repository.', 'auth', 'unknown host key'],
  ["remote: Invalid username or password.\nfatal: Authentication failed for 'https://example.test/x.git/'", 'auth', 'token expired'],
  ["fatal: unable to access 'https://example.test/x.git/': The requested URL returned error: 403", 'auth', 'http 403'],
  ["fatal: could not read Username for 'http://127.0.0.1:41234': terminal prompts disabled", 'auth', 'a remote that asks for a login, with prompts off'],
  ['remote: HTTP Basic: Access denied\nfatal: Authentication failed for', 'auth', 'gitlab style'],
  // network
  ["fatal: unable to access 'https://example.test/x.git/': Could not resolve host: example.test", 'network', 'offline (http)'],
  ['ssh: Could not resolve hostname example.test: nodename nor servname provided, or not known\nfatal: Could not read from remote repository.', 'network', 'offline (ssh)'],
  ["fatal: unable to access 'http://127.0.0.1:1/x.git/': Failed to connect to 127.0.0.1 port 1 after 0 ms: Couldn't connect to server", 'network', 'connection refused'],
  ['ssh: connect to host example.test port 22: Connection refused\nfatal: Could not read from remote repository.', 'network', 'ssh refused'],
  ['ssh: connect to host example.test port 22: Network is unreachable', 'network', 'no network'],
  ["fatal: unable to access 'https://example.test/x.git/': Recv failure: Connection reset by peer", 'network', 'connection dropped'],
  // timeout (a slow network is "did not answer", not "cannot be reached")
  ["fatal: unable to access 'https://example.test/x.git/': Failed to connect to example.test port 443 after 75003 ms: Connection timed out", 'timeout', 'connect timeout'],
  // nonFastForward
  [
    "To example.test:team/repo.git\n ! [rejected]        main -> main (non-fast-forward)\nerror: failed to push some refs to 'example.test:team/repo.git'",
    'nonFastForward',
    'push rejected',
  ],
  [' ! [rejected]        feature -> feature (fetch first)', 'nonFastForward', 'remote has newer work'],
  ['hint: Updates were rejected because the tip of your current branch is behind', 'nonFastForward', 'hint text'],
  // noUpstream
  [
    'fatal: The current branch feature has no upstream branch.\nTo push the current branch and set the remote as upstream, use',
    'noUpstream',
    'push without upstream',
  ],
  ['There is no tracking information for the current branch.\nPlease specify which branch you want to merge with.', 'noUpstream', 'pull without upstream'],
  ["fatal: couldn't find remote ref feature/x", 'noUpstream', 'pull a branch the remote does not have'],
  ["Your configuration specifies to merge with the ref 'refs/heads/x'\nfrom the remote, but no such ref was fetched.", 'noUpstream', 'upstream branch was deleted'],
  // conflict
  ['CONFLICT (content): Merge conflict in notes/plan.md\nAutomatic merge failed; fix conflicts and then commit the result.', 'conflict', 'merge'],
  ['error: Pulling is not possible because you have unmerged files.', 'conflict', 'pull with unmerged files'],
  ['fatal: You have not concluded your merge (MERGE_HEAD exists).', 'conflict', 'merge in progress'],
  ['CONFLICT (modify/delete): a.md deleted in HEAD and modified in stash.', 'conflict', 'stash pop'],
  // dirtyTree
  [
    'error: Your local changes to the following files would be overwritten by merge:\n\tnotes/plan.md\nPlease commit your changes or stash them before you merge.',
    'dirtyTree',
    'merge over local changes',
  ],
  ['error: Your local changes to the following files would be overwritten by checkout:\n\ta.md', 'dirtyTree', 'switch over local changes'],
  ['error: The following untracked working tree files would be overwritten by checkout:\n\ta.md\nPlease move or remove them before you switch branches.', 'dirtyTree', 'untracked file in the way'],
  // identity
  ['Author identity unknown\n\n*** Please tell me who you are.\n\nRun\n\n  git config --global user.email "you@example.com"\n  git config --global user.name "Your Name"\n\nfatal: unable to auto-detect email address (got \'me@host.(none)\')', 'identity', 'commit without a name'],
  ['Committer identity unknown\n\n*** Please tell me who you are.\n\nfatal: empty ident name (for <>) not allowed', 'identity', 'merge commit or stash without an identity'],
  ["fatal: unable to auto-detect email address (got 'me@host.(none)')", 'identity', 'only the last line'],
  ['fatal: empty ident name (for <me@example.test>) not allowed', 'identity', 'empty name'],
  // notARepo
  ['fatal: not a git repository (or any of the parent directories): .git', 'notARepo', 'plain folder'],
  ['Cannot use simple-git on a directory that does not exist', 'notARepo', 'folder is gone'],
  // noRemote
  ["fatal: 'origin' does not appear to be a git repository\nfatal: Could not read from remote repository.", 'noRemote', 'remote name unknown'],
  ["fatal: No such remote 'origin'", 'noRemote', 'no such remote'],
  ['fatal: No configured push destination.', 'noRemote', 'push without a remote'],
  ['fatal: No remote repository specified.  Please, specify either a URL or a remote name', 'noRemote', 'pull without a remote'],
  ["remote: Repository not found.\nfatal: repository 'https://example.test/team/repo.git/' not found", 'noRemote', 'address has no repository'],
  ["fatal: unable to access 'https://example.test/team/repo.git/': The requested URL returned error: 404", 'noRemote', 'http 404'],
  // timeout
  ['block timeout reached', 'timeout', 'simple-git silence timeout'],
  ['ssh: connect to host example.test port 22: Operation timed out', 'timeout', 'network timeout'],
  // gitMissing
  ['Error: spawn /nonexistent/git ENOENT\n    at ChildProcess._handle.onexit (node:internal/child_process:285:19)', 'gitMissing', 'binary missing'],
  ['Error: spawn /etc/hosts EACCES', 'gitMissing', 'binary not executable'],
  ['xcode-select: note: No developer tools were found, requesting install.', 'gitMissing', 'macOS shim without tools'],
  // unknown
  ['fatal: bad revision', 'unknown', 'anything else'],
  ['', 'unknown', 'empty'],
];

describe('classifyGitFailure', () => {
  it.each(TABLE)('maps %j to %s (%s)', (stderr, kind) => {
    expect(classifyGitFailure(stderr)).toBe(kind);
  });

  it('prefers the specific situation: a conflict message that also mentions local changes is a conflict', () => {
    expect(classifyGitFailure('error: Your local changes would be overwritten\nCONFLICT (content): Merge conflict in a.md')).toBe('conflict');
  });
});

describe('toGitError', () => {
  it('keeps the raw stderr, the arguments and the kind', () => {
    const error = toGitError({ message: 'fatal: not a git repository (or any of the parent directories): .git\n' }, ['status', '--porcelain=v2']);

    expect(error).toBeInstanceOf(GitError);
    expect(error.kind).toBe('notARepo');
    expect(error.stderr).toBe('fatal: not a git repository (or any of the parent directories): .git\n');
    expect(error.args).toEqual(['status', '--porcelain=v2']);
    expect(error.message).toBe('fatal: not a git repository (or any of the parent directories): .git');
  });

  it('recognises the timeout plugin of simple-git and process start failures by code', () => {
    expect(toGitError({ message: 'whatever', plugin: 'timeout' }).kind).toBe('timeout');
    expect(toGitError({ message: 'spawn git ENOENT', code: 'ENOENT' }).kind).toBe('gitMissing');
  });

  it('passes a GitError through unchanged and wraps plain strings and unknown values', () => {
    const original = new GitError('auth', 'denied');

    expect(toGitError(original)).toBe(original);
    expect(toGitError('fatal: not a git repository').kind).toBe('notARepo');
    expect(toGitError(42).kind).toBe('unknown');
  });
});
