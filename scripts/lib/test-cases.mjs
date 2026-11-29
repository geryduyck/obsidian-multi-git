/**
 * What to try in the generated test vault: one list, printed when make-test-vault.mjs finishes and written to
 * `<vault>/MGIT-TEST-CASES.md` (the vault root is not a git repository, so the file never ends up in a commit).
 * Keep it in step with the scenarios that make-test-vault.mjs creates.
 */

/** The file in the vault root that holds the list. */
export const CASES_FILE = 'MGIT-TEST-CASES.md';

/**
 * @typedef {{ branch: string, steps: string, result: string }} TestCase
 * @typedef {{ repo: string, path: string, cases: TestCase[] }} RepoCases
 */

/** @type {RepoCases[]} */
export const TEST_CASES = [
  {
    repo: 'project-alpha',
    path: 'project-alpha',
    cases: [
      {
        branch: 'main',
        steps: 'Fetch, then Pull.',
        result: 'A conflict in notes/plan.md: you and Colin both changed the Status line. Try Keep mine, Use theirs, Decide per section, or Cancel merge.',
      },
      {
        branch: 'budget-update',
        steps: 'Switch to this branch, Fetch, then Pull.',
        result:
          'Three conflicts of different kinds: data/budget.csv (the same row changed on both sides), assets/logo.png (two different pictures) and notes/old-risks.md (you edited it, Colin deleted it).',
      },
    ],
  },
  {
    repo: 'project-beta',
    path: 'clients/project-beta',
    cases: [
      { branch: 'main', steps: 'Fetch, then Pull.', result: 'One new commit from Colin ("Add risks to the overview") comes in without a conflict.' },
      {
        branch: 'colleague/refresh-intro',
        steps: 'Fetch, then open Reviews.',
        result: 'An Incoming card from Colin with 1 commit, 1 file and no review note (status Open). Try View changes and Check out to test.',
      },
    ],
  },
  {
    repo: 'project-gamma',
    path: 'archive/2024/project-gamma',
    cases: [
      {
        branch: 'main',
        steps: 'Open Changes.',
        result: 'One modified note (notes/log.md) and one new note (notes/new-idea.md). Try Stage, Commit and Discard.',
      },
    ],
  },
  {
    repo: 'project-delta',
    path: 'clients/project-delta',
    cases: [
      {
        branch: 'colleague/meeting-templates',
        steps: 'Fetch, open Reviews, look under Incoming.',
        result:
          'A card with a note from Colin, 3 commits and 6 files (two added, two modified, one renamed, one deleted). Try View changes, Check out to test, Request changes and Approve (it merges into main without a conflict).',
      },
      {
        branch: 'colleague/fix-glossary-typos',
        steps: 'Same place: the small one.',
        result: 'A card with a short note, 1 commit and 1 file. Approve merges it without a conflict. Request changes sends feedback without a checkout.',
      },
      {
        branch: 'colleague/earlier-launch',
        steps: 'Choose Approve.',
        result:
          'The approval is saved, then the merge into main stops on a conflict in notes/roadmap.md (the Public launch line, which you changed on main after Colin branched). Resolve it, or cancel the merge: the approval stays.',
      },
      {
        branch: 'vera/launch-plan',
        steps: 'Fetch, open Reviews, look under Outgoing.',
        result: 'Status Changes requested, with a feedback block from Colin. Switch to the branch, commit a change and push: the status becomes Updated.',
      },
      {
        branch: 'vera/faq-update',
        steps: 'Fetch, open Reviews, open the collapsed Approved group.',
        result: 'Status Approved: Colin approved your work and it is still on the shared copy. Merge it into main.',
      },
    ],
  },
];

/** The list as plain text, for the terminal. */
export function casesAsText(groups = TEST_CASES) {
  const lines = ['What to try (in Obsidian: open Multi Git, pick the repository, press Fetch first where it says so):'];
  for (const group of groups) {
    lines.push('', group.repo === group.path ? group.repo : `${group.repo} (${group.path})`);
    for (const item of group.cases) lines.push(`  - ${item.branch}: ${item.steps}`, `      Expect: ${item.result}`);
  }
  return `${lines.join('\n')}\n`;
}

/** The list as a small Markdown note, for `<vault>/MGIT-TEST-CASES.md`. */
export function casesAsMarkdown(groups = TEST_CASES) {
  const lines = [
    '# Multi Git test cases',
    '',
    'Open Multi Git, pick the repository and press Fetch first. You are Vera Vault; the colleague is Colin Colleague.',
    '',
    'Approving, merging and pulling change the repositories: to start again, run the script with `--force-recreate`.',
  ];
  for (const group of groups) {
    lines.push('', group.repo === group.path ? `## ${group.repo}` : `## ${group.repo} (\`${group.path}\`)`, '');
    for (const item of group.cases) lines.push(`- \`${item.branch}\`: ${item.steps} Expect: ${item.result}`);
  }
  return `${lines.join('\n')}\n`;
}
