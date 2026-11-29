#!/usr/bin/env node
/**
 * Creates a ready-made Obsidian vault for manual testing of Multi Git.
 *
 *   node scripts/make-test-vault.mjs <dir> [--force-recreate]
 *
 * <dir> becomes the vault (a "client"); <dir>-remotes holds the shared copies and the colleague.
 *
 *   <dir>/                                  vault root (not a git repository)
 *     Welcome.md                            note outside any repository
 *     MGIT-TEST-CASES.md                    what to try, per repository and branch (also printed at the end)
 *     project-alpha/                        repo, depth 1: ready-made pull conflicts (main, and branch budget-update)
 *       external/nested-repo/               a repository inside a repository (must be ignored)
 *     clients/project-beta/                 repo, depth 2: colleague's review branch, news on main
 *     archive/2024/project-gamma/           repo, depth 3: uncommitted changes
 *     clients/project-delta/                repo, depth 2: incoming and outgoing reviews, a review that conflicts when approved
 *   <dir>-remotes/
 *     <name>.git                            bare "origin" of each repo
 *     colleague/<name>                      the colleague's clone of each repo
 *
 * <dir> may start with `~/`. It must not be the filesystem root, your home folder, or a folder inside
 * this project unless its name contains `test-vault` (the .gitignore of the project ignores those).
 *
 * Safety:
 *   - Only <dir> and <dir>-remotes are ever written to. Git runs with an isolated configuration
 *     (see scripts/lib/isolated-git.mjs), so nothing of the real user config is read or changed.
 *   - It refuses to run when <dir> or <dir>-remotes exists and is not empty. With --force-recreate
 *     it deletes such a folder only when it contains the marker file `.mgit-test-vault` that this
 *     script wrote itself.
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isMainModule } from './lib/is-main.mjs';
import { createGitRunner, createIsolatedHome, isolatedGitEnv } from './lib/isolated-git.mjs';
import { reviewNoteMessageArgs } from './lib/review-notes.mjs';
import { solidPng } from './lib/solid-png.mjs';
import { CASES_FILE, casesAsMarkdown, casesAsText } from './lib/test-cases.mjs';
import { hasMarker, MARKER_FILE, MARKER_TEXT, normaliseFolder, vaultLocationProblem } from './lib/test-vault.mjs';

export { MARKER_FILE };

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const VAULT_USER = { name: 'Vera Vault', email: 'vera.vault@example.test' };
const COLLEAGUE = { name: 'Colin Colleague', email: 'colin.colleague@example.test' };

/** The repositories of the vault: where they live inside the vault, and what they contain. */
const REPOS = [
  { name: 'project-alpha', path: 'project-alpha' },
  { name: 'project-beta', path: 'clients/project-beta' },
  { name: 'project-gamma', path: 'archive/2024/project-gamma' },
  { name: 'project-delta', path: 'clients/project-delta' },
];

const FILES = {
  'project-alpha': {
    'README.md': '# Project Alpha\n\nA small project with ready-made pull conflicts.\n',
    'notes/plan.md': '# Project plan\n\nStatus: draft\nOwner: Vera Vault\nNext review: to be decided\n',
    'notes/ideas.md': '# Ideas\n\n- Interview two customers\n- Draft the one-page summary\n',
    // The three files that the branch budget-update puts in conflict: text, a picture, and a note that one side deletes.
    'data/budget.csv': 'item,owner,amount\nHosting,Vera Vault,1200\nDesign,Colin Colleague,3000\nTraining,Vera Vault,800\n',
    'assets/logo.png': solidPng(96, 96, [158, 158, 158]),
    'notes/old-risks.md': '# Old risks\n\n- Supplier delay\n- Budget overrun\n',
    '.gitignore': 'external/\n',
  },
  'project-beta': {
    'README.md': '# Project Beta\n\nA project with a colleague\'s review branch.\n',
    'docs/intro.md': '# Introduction\n\nBeta helps teams share meeting notes.\n',
    'docs/overview.md': '# Overview\n\nThree sections: goals, scope and timeline.\n',
  },
  'project-gamma': {
    'README.md': '# Project Gamma\n\nAn archived project that still has unsaved work.\n',
    'notes/log.md': '# Log\n\n- 2024-01-08: kick-off\n- 2024-02-12: first delivery\n',
  },
  'project-delta': {
    'README.md': '# Project Delta\n\nA project to try reviews: colleagues ask you to look at their work, and you ask them to look at yours.\n',
    'docs/agenda.md': '# Agenda\n\n1. Welcome\n2. Status of the open items\n3. Decisions\n4. Any other business\n5. Next meeting\n',
    'docs/decisions.md': '# Decisions\n\n- Meetings start at 10:00.\n- Notes are shared the same day.\n',
    'docs/attendees.md': '# Attendees\n\n- Vera Vault\n- Colin Colleague\n- Priya Partner\n',
    'docs/old-checklist.md': '# Old checklist\n\n- Book a room\n- Send the invitation\n',
    'notes/roadmap.md': '# Roadmap\n\nBeta release: May\nPublic launch: September\nReview: monthly\n',
    'notes/glossary.md':
      '# Glossary\n\n- Agenda: the list of topics for a meeting.\n- Decision: something the group agreed on.\n- Atendee: a person who takes part in a meeting.\n- Folow-up: an action that comes out of a meeting.\n',
    'notes/launch-plan.md': '# Launch plan\n\nKick-off meeting: to be decided\nSteps: to be written\n',
    'notes/faq.md': '# FAQ\n\nQ: Where do I find the meeting notes?\nA: In the docs folder.\n',
  },
};

const WELCOME = `# Multi Git test vault

This vault was generated by \`scripts/make-test-vault.mjs\`. It is not a git repository itself. You are Vera Vault; the colleague is Colin Colleague. The full list of things to try, per repository and branch, is in [[MGIT-TEST-CASES]].

Repositories to try:

- \`project-alpha\`: you and a colleague both changed the status line in \`notes/plan.md\`. Fetch, then Pull to meet a conflict. The branch \`budget-update\` holds a second pull conflict (a spreadsheet, a picture and a deleted note). A repository inside it (\`external/nested-repo\`) must not be listed.
- \`clients/project-beta\`: a colleague shared the branch \`colleague/refresh-intro\` for review, and added news to main (use Fetch).
- \`archive/2024/project-gamma\`: has a modified note and a new untracked note.
- \`clients/project-delta\`: reviews. After a Fetch, three colleague branches wait for your review (one of them conflicts with main when you approve it), one of your branches has feedback and one is approved.
`;

/** Where each folder of this script lives, given the vault folder (`~/` is expanded, relative paths use the cwd). */
export function layoutFor(dir, home = homedir()) {
  const vaultDir = normaliseFolder(dir, home);
  return { vaultDir, remotesDir: `${vaultDir}-remotes` };
}

function isEmptyDir(path) {
  return readdirSync(path).length === 0;
}

/** Throws unless `dir` is a plain folder (or absent) that is safe to create the vault in. */
function assertUsableTarget(dir, label, { projectRoot, home }) {
  if (existsSync(dir) && lstatSync(dir).isSymbolicLink()) {
    throw new Error(`Refusing to use ${dir} as the ${label}: it is a symbolic link.`);
  }
  if (existsSync(dir) && !lstatSync(dir).isDirectory()) {
    throw new Error(`Refusing to use ${dir} as the ${label}: it exists and is not a folder.`);
  }
  const problem = vaultLocationProblem(dir, { projectRoot, home });
  if (problem) throw new Error(`Refusing to use ${dir} as the ${label}: ${problem}. Choose a new folder for it.`);
}

/**
 * Creates the vault and its remotes.
 *
 * @param {{ dir: string, forceRecreate?: boolean, log?: (message: string) => void, projectRoot?: string, home?: string }} options
 *   `projectRoot` and `home` are the folders that are refused (default: this project, the user's home); tests inject their own.
 * @returns {{ vaultDir: string, remotesDir: string, repos: { name: string, path: string, dir: string, remote: string, colleagueDir: string }[], casesFile: string }}
 */
export function createTestVault({ dir, forceRecreate = false, log = () => {}, projectRoot = PROJECT_ROOT, home = homedir() }) {
  if (!dir) throw new Error('Missing folder. Usage: node scripts/make-test-vault.mjs <dir> [--force-recreate]');
  const { vaultDir, remotesDir } = layoutFor(dir, home);
  const targets = [
    { dir: vaultDir, label: 'vault folder' },
    { dir: remotesDir, label: 'remotes folder' },
  ];

  // Decide everything before touching the disk: nothing is deleted when any check fails.
  for (const target of targets) assertUsableTarget(target.dir, target.label, { projectRoot, home });
  const occupied = targets.filter((t) => existsSync(t.dir) && !isEmptyDir(t.dir));
  if (occupied.length > 0 && !forceRecreate) {
    throw new Error(
      `${occupied.map((t) => t.dir).join(' and ')} already exists and is not empty. ` +
        'Choose another folder, or add --force-recreate to rebuild a folder this script created earlier.',
    );
  }
  for (const target of occupied) {
    if (!hasMarker(target.dir)) {
      throw new Error(
        `Refusing to delete ${target.dir}: it does not contain the ${MARKER_FILE} marker written by this script. ` +
          'Nothing was changed.',
      );
    }
  }

  for (const target of occupied) {
    log(`Removing the earlier test vault folder ${target.dir}`);
    rmSync(target.dir, { recursive: true, force: true });
  }
  for (const target of targets) {
    mkdirSync(target.dir, { recursive: true });
    writeFileSync(join(target.dir, MARKER_FILE), MARKER_TEXT);
  }

  const gitHome = join(remotesDir, '.git-home');
  createIsolatedHome(gitHome);
  const git = createGitRunner({ env: isolatedGitEnv(gitHome), allowedRoots: [vaultDir, remotesDir] });

  const identify = (repoDir, identity) => {
    git(repoDir, 'config', 'user.name', identity.name);
    git(repoDir, 'config', 'user.email', identity.email);
  };
  const write = (repoDir, repoPath, content) => {
    const target = join(repoDir, repoPath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  };
  const commit = (repoDir, repoPath, content, message) => {
    write(repoDir, repoPath, content);
    git(repoDir, 'add', '--', repoPath);
    git(repoDir, 'commit', '-m', message);
  };
  /** One commit with several changes: files to write (path: content), files to move ([from, to]) and files to remove. */
  const change = (repoDir, message, { files = {}, move = [], remove = [] }) => {
    for (const [from, to] of move) git(repoDir, 'mv', '--', from, to);
    for (const path of remove) git(repoDir, 'rm', '--quiet', '--', path);
    for (const [path, content] of Object.entries(files)) {
      write(repoDir, path, content);
      git(repoDir, 'add', '--', path);
    }
    git(repoDir, 'commit', '--quiet', '-m', message);
  };
  /** A review note on the branch that is checked out: an empty commit in the format the plugin writes and reads. */
  const addNote = (repoDir, status, text, reviewer) => {
    git(repoDir, 'commit', '--quiet', '--allow-empty', ...reviewNoteMessageArgs(status, text, reviewer));
  };
  /** The colleague answers a review on the shared copy without a checkout, like the plugin: `git commit-tree`, then a push. */
  const answerReview = (repoDir, branch, status, text, reviewer) => {
    git(repoDir, 'fetch', '--quiet', 'origin');
    const tip = git(repoDir, 'rev-parse', `refs/remotes/origin/${branch}`);
    const note = git(repoDir, 'commit-tree', `${tip}^{tree}`, '-p', tip, ...reviewNoteMessageArgs(status, text, reviewer));
    git(repoDir, 'push', '--quiet', 'origin', `${note}:refs/heads/${branch}`);
  };
  /** Shares the branch that is checked out (it gets the shared copy as upstream) and goes back to main. */
  const shareAndLeave = (repoDir, branch) => {
    git(repoDir, 'push', '--quiet', '--set-upstream', 'origin', branch);
    git(repoDir, 'switch', '--quiet', 'main');
  };

  mkdirSync(join(vaultDir, '.obsidian'), { recursive: true });
  writeFileSync(join(vaultDir, '.obsidian', 'app.json'), '{}\n');
  writeFileSync(join(vaultDir, '.obsidian', 'community-plugins.json'), '["multi-git"]\n');
  writeFileSync(join(vaultDir, 'Welcome.md'), WELCOME);

  const repos = REPOS.map(({ name, path }) => {
    const repoDir = join(vaultDir, path);
    const remote = join(remotesDir, `${name}.git`);
    const colleagueDir = join(remotesDir, 'colleague', name);
    log(`Creating ${path}`);

    mkdirSync(remote, { recursive: true });
    git(remote, 'init', '--bare', '--initial-branch=main');

    // The vault user makes the first commit and shares it.
    mkdirSync(dirname(repoDir), { recursive: true });
    git(dirname(repoDir), 'clone', '--quiet', remote, repoDir);
    identify(repoDir, VAULT_USER);
    for (const [file, content] of Object.entries(FILES[name])) write(repoDir, file, content);
    git(repoDir, 'add', '--all');
    git(repoDir, 'commit', '-m', 'Start the project');
    git(repoDir, 'push', '--quiet', '--set-upstream', 'origin', 'main');

    // The colleague clones the shared copy.
    mkdirSync(dirname(colleagueDir), { recursive: true });
    git(dirname(colleagueDir), 'clone', '--quiet', remote, colleagueDir);
    identify(colleagueDir, COLLEAGUE);

    return { name, path, dir: repoDir, remote, colleagueDir };
  });

  const byName = Object.fromEntries(repos.map((repo) => [repo.name, repo]));
  const alpha = byName['project-alpha'];
  const beta = byName['project-beta'];
  const gamma = byName['project-gamma'];
  const delta = byName['project-delta'];

  // Alpha: a repository inside a repository (ignored by git through .gitignore, ignored by discovery
  // because scanning never descends into a repository), and conflicts waiting to happen.
  const nested = join(alpha.dir, 'external', 'nested-repo');
  mkdirSync(nested, { recursive: true });
  git(nested, 'init', '--quiet', '--initial-branch=main');
  identify(nested, VAULT_USER);
  commit(nested, 'README.md', '# Nested repository\n\nDiscovery must not list this one.\n', 'Nested repository');

  // Alpha, second pull conflict, on the branch budget-update: you share it, the colleague pushes a change, and you commit a
  // different change on your own copy. Fetch, then Pull on that branch meets three kinds of conflict: a text file (the same
  // row of the CSV), a picture (two different colours) and a note that you edited and the colleague deleted.
  git(alpha.dir, 'switch', '--quiet', '--create', 'budget-update');
  shareAndLeave(alpha.dir, 'budget-update');
  git(alpha.colleagueDir, 'fetch', '--quiet', 'origin');
  git(alpha.colleagueDir, 'switch', '--quiet', '--create', 'budget-update', 'origin/budget-update');
  change(alpha.colleagueDir, 'Raise the design budget, new logo, drop the old risks', {
    files: {
      'data/budget.csv': 'item,owner,amount\nHosting,Vera Vault,1200\nDesign,Colin Colleague,3600\nTraining,Vera Vault,800\n',
      'assets/logo.png': solidPng(96, 96, [230, 120, 30]),
    },
    remove: ['notes/old-risks.md'],
  });
  git(alpha.colleagueDir, 'push', '--quiet', 'origin', 'budget-update');
  git(alpha.colleagueDir, 'switch', '--quiet', 'main');
  git(alpha.dir, 'switch', '--quiet', 'budget-update');
  change(alpha.dir, 'Lower the design budget, new logo, add a risk', {
    files: {
      'data/budget.csv': 'item,owner,amount\nHosting,Vera Vault,1200\nDesign,Colin Colleague,2500\nTraining,Vera Vault,800\n',
      'assets/logo.png': solidPng(96, 96, [20, 150, 150]),
      'notes/old-risks.md': '# Old risks\n\n- Supplier delay\n- Budget overrun\n- Staff holiday\n',
    },
  });
  git(alpha.dir, 'switch', '--quiet', 'main');

  // Alpha, the first pull conflict, on main.
  commit(
    alpha.colleagueDir,
    'notes/plan.md',
    '# Project plan\n\nStatus: approved by the client\nOwner: Vera Vault\nNext review: to be decided\n',
    'Mark the plan as approved',
  );
  git(alpha.colleagueDir, 'push', '--quiet', 'origin', 'main');
  commit(
    alpha.dir,
    'notes/plan.md',
    '# Project plan\n\nStatus: ready for review\nOwner: Vera Vault\nNext review: to be decided\n',
    'Mark the plan as ready for review',
  );

  // Beta: the colleague shares a branch for review and adds news to main. Nothing is fetched yet.
  git(beta.colleagueDir, 'switch', '--quiet', '--create', 'colleague/refresh-intro');
  commit(
    beta.colleagueDir,
    'docs/intro.md',
    '# Introduction\n\nBeta helps teams share meeting notes and decisions in one place.\n\nIt works offline.\n',
    'Refresh the introduction',
  );
  git(beta.colleagueDir, 'push', '--quiet', '--set-upstream', 'origin', 'colleague/refresh-intro');
  git(beta.colleagueDir, 'switch', '--quiet', 'main');
  commit(beta.colleagueDir, 'docs/overview.md', '# Overview\n\nFour sections: goals, scope, timeline and risks.\n', 'Add risks to the overview');
  git(beta.colleagueDir, 'push', '--quiet', 'origin', 'main');

  // Gamma: uncommitted work (one modified note, one new note).
  write(gamma.dir, 'notes/log.md', '# Log\n\n- 2024-01-08: kick-off\n- 2024-02-12: first delivery\n- 2024-03-04: wrap-up (unsaved)\n');
  write(gamma.dir, 'notes/new-idea.md', '# New idea\n\nStill untracked.\n');

  // Delta: reviews. Every note below is an empty commit with the Multi-Git-Review trailers (see scripts/lib/review-notes.mjs).
  // Incoming: the colleague shares three branches with a "review requested" note. A big one (two notes added, two modified, one
  // renamed, one deleted), a small one, and one that conflicts with main (see below).
  const colleagueBranch = (branch, work, requestText) => {
    git(delta.colleagueDir, 'switch', '--quiet', '--create', branch);
    for (const [message, changes] of work) change(delta.colleagueDir, message, changes);
    addNote(delta.colleagueDir, 'requested', requestText, COLLEAGUE);
    shareAndLeave(delta.colleagueDir, branch);
  };
  colleagueBranch(
    'colleague/meeting-templates',
    [
      [
        'Add meeting templates',
        {
          files: {
            'docs/templates/meeting.md': '# Meeting template\n\nDate:\nAttendees:\nAgenda:\nDecisions:\nActions:\n',
            'docs/templates/standup.md': '# Stand-up template\n\nYesterday:\nToday:\nBlocked by:\n',
          },
        },
      ],
      [
        'Shorten the agenda and record the decision about templates',
        {
          files: {
            'docs/agenda.md': '# Agenda\n\n1. Welcome\n2. Open items\n3. Decisions\n4. Next meeting\n',
            'docs/decisions.md':
              '# Decisions\n\n- Meetings start at 10:00.\n- Notes are shared the same day.\n- Every meeting uses a template from docs/templates.\n',
          },
        },
      ],
      ['Tidy the docs folder', { move: [['docs/attendees.md', 'docs/participants.md']], remove: ['docs/old-checklist.md'] }],
    ],
    "Please look at the new templates in docs/templates and the shorter agenda. I also renamed the attendees list and removed the old checklist. I would like to use all of it from next week's meeting.",
  );
  colleagueBranch(
    'colleague/fix-glossary-typos',
    [
      [
        'Fix two typos in the glossary',
        {
          files: {
            'notes/glossary.md':
              '# Glossary\n\n- Agenda: the list of topics for a meeting.\n- Decision: something the group agreed on.\n- Attendee: a person who takes part in a meeting.\n- Follow-up: an action that comes out of a meeting.\n',
          },
        },
      ],
    ],
    'Small one: two typos in the glossary.',
  );
  // This one changes the Public launch line of the roadmap. You change the same line on main right after, so approving it conflicts.
  colleagueBranch(
    'colleague/earlier-launch',
    [
      [
        'Bring the public launch forward to July',
        {
          files: {
            'notes/roadmap.md': '# Roadmap\n\nBeta release: May\nPublic launch: July\nReview: monthly\n',
            'notes/launch-risks.md': '# Launch risks\n\n- The templates may not be ready by July.\n- The audit week is early September.\n',
          },
        },
      ],
    ],
    'I think we can launch earlier. The risks are in notes/launch-risks.md. Could you have a look?',
  );
  commit(delta.dir, 'notes/roadmap.md', '# Roadmap\n\nBeta release: May\nPublic launch: October\nReview: monthly\n', 'Move the public launch to October');
  git(delta.dir, 'push', '--quiet', 'origin', 'main');

  // Outgoing: two branches of yours that you shared for review. The colleague answered both on the shared copy, and you have not
  // fetched the answers yet: one asks for changes (with feedback), the other approves.
  git(delta.dir, 'switch', '--quiet', '--create', 'vera/launch-plan');
  commit(
    delta.dir,
    'notes/launch-plan.md',
    '# Launch plan\n\nKick-off meeting: 2 June\nSteps:\n\n1. Finish the templates\n2. Announce the launch\n3. Hold the kick-off meeting\n',
    'Write the launch plan',
  );
  addNote(delta.dir, 'requested', 'Could you check the date of the kick-off and the steps?', VAULT_USER);
  shareAndLeave(delta.dir, 'vera/launch-plan');
  git(delta.dir, 'switch', '--quiet', '--create', 'vera/faq-update');
  commit(
    delta.dir,
    'notes/faq.md',
    '# FAQ\n\nQ: Where do I find the meeting notes?\nA: In the docs folder.\n\nQ: Who can change the templates?\nA: Anyone, after a review.\n',
    'Add a question to the FAQ',
  );
  addNote(delta.dir, 'requested', 'A small addition to the FAQ. Ready when you are.', VAULT_USER);
  shareAndLeave(delta.dir, 'vera/faq-update');
  answerReview(
    delta.colleagueDir,
    'vera/launch-plan',
    'changes-requested',
    'The kick-off clashes with the audit week. Please move it to 9 June and say who owns each step.',
    COLLEAGUE,
  );
  answerReview(delta.colleagueDir, 'vera/faq-update', 'approved', '', COLLEAGUE);

  // The list of cases goes in the vault root: it is not a git repository, so the file is never part of a commit.
  const casesFile = join(vaultDir, CASES_FILE);
  writeFileSync(casesFile, casesAsMarkdown());

  return { vaultDir, remotesDir, repos, casesFile };
}

function parseArgs(argv) {
  const flags = new Set(argv.filter((arg) => arg.startsWith('--')));
  const positional = argv.filter((arg) => !arg.startsWith('--'));
  const unknown = [...flags].filter((flag) => flag !== '--force-recreate' && flag !== '--help');
  if (unknown.length > 0) throw new Error(`Unknown option ${unknown.join(', ')}. Usage: node scripts/make-test-vault.mjs <dir> [--force-recreate]`);
  if (positional.length > 1) throw new Error('Give exactly one folder. Usage: node scripts/make-test-vault.mjs <dir> [--force-recreate]');
  return { dir: positional[0], forceRecreate: flags.has('--force-recreate'), help: flags.has('--help') };
}

if (isMainModule(import.meta.url)) {
  try {
    const { dir, forceRecreate, help } = parseArgs(process.argv.slice(2));
    if (help) {
      process.stdout.write('Usage: node scripts/make-test-vault.mjs <dir> [--force-recreate]\n');
      process.exit(0);
    }
    const { vaultDir, remotesDir, repos, casesFile } = createTestVault({
      dir,
      forceRecreate,
      log: (message) => process.stdout.write(`${message}\n`),
    });
    process.stdout.write(
      [
        '',
        `Test vault ready: ${vaultDir}`,
        `Remotes and colleague clones: ${remotesDir}`,
        '',
        'Repositories:',
        ...repos.map((repo) => `  ${repo.path}`),
        '',
        'Try it:',
        `  1. Open ${vaultDir} as a vault in Obsidian (Open folder as vault).`,
        `  2. MGIT_TEST_VAULT=${vaultDir} npm run dev   (builds and copies the plugin into the vault)`,
        '  3. Enable community plugins, then enable Multi Git.',
        '',
        casesAsText(),
        `The same list is in ${casesFile}`,
        '',
      ].join('\n'),
    );
  } catch (error) {
    process.stderr.write(`make-test-vault: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
