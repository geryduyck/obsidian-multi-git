/**
 * Every user-facing string lives here, in British English, so the wording can be reviewed in one place.
 * Plain language first: technical terms only appear as a second, optional hint.
 * Later milestones add their own sections.
 */
export const STRINGS = {
  plugin: {
    name: 'Multi Git',
  },
  commands: {
    open: 'Open Multi Git',
    rescan: 'Rescan repositories',
  },
  view: {
    title: 'Multi Git',
  },
  header: {
    repoSelectorLabel: 'Repository',
    repoPlaceholder: 'No repository selected',
    vaultRoot: 'Vault root',
    listLabel: 'Repositories',
    filterLabel: 'Filter repositories',
    filterPlaceholder: 'Filter repositories',
    noMatches: 'No repositories match.',
    hasChanges: 'Has uncommitted changes',
    selected: 'Selected',
    detachedAt: (shortId: string): string => `Detached at ${shortId}`,
    detached: 'Detached',
    noCommits: 'No commits yet',
    noBranchInfo: 'Branch unknown',
    branchChipLabel: 'Current branch',
    branchChipHint: 'The branch you are working on. Switching branches arrives with the Branches tab.',
  },
  sync: {
    groupLabel: 'Shared copy',
    fetch: 'Fetch',
    pull: 'Pull',
    push: 'Push',
    fetchHint: 'Check the shared copy for news without changing your files',
    pullHint: "Bring colleagues' changes into your branch",
    pushHint: 'Send your save points to the shared copy',
    unavailable: 'Not available yet',
    refresh: 'Refresh',
    more: 'More actions',
  },
  tabs: {
    listLabel: 'Sections',
    changes: 'Changes',
    branches: 'Branches',
    history: 'History',
    reviews: 'Reviews',
  },
  panels: {
    changes: 'Your changed files will appear here.',
    branches: 'Your branches will appear here.',
    history: 'The history of this repository will appear here.',
    reviews: 'Work that colleagues share for review will appear here.',
  },
  menu: {
    rescan: 'Rescan repositories',
    openFolder: 'Open repository folder in system file manager',
    settings: 'Settings',
  },
  states: {
    scanning: 'Looking for repositories...',
    openSettings: 'Open settings',
    rescan: 'Rescan',
    gitMissing: {
      title: 'Git was not found on this computer',
      body: 'Multi Git needs git to work with your repositories.',
      install: 'How to install git',
      installUrl: 'https://git-scm.com/downloads',
      hint: 'After installing git, press Rescan. If git is already installed, tell Multi Git where to find it in the settings.',
    },
    rootIsRepo: {
      title: 'Your vault itself is a git repository',
      body: 'Switch to Single repository mode or remove the root repository.',
      switchToSingle: 'Switch to single mode',
    },
    singleNotRepo: {
      title: 'This folder is not a git repository',
      body: (path: string): string =>
        `The folder "${path}" is not the top folder of a git repository. Choose another folder in the settings.`,
      vaultRoot: 'the vault folder',
    },
    noRepos: {
      title: 'No repositories found in this vault',
      body: (depth: number): string =>
        `Multi Git looks for folders that contain a git repository, up to ${depth} ${depth === 1 ? 'level' : 'levels'} below the vault. ` +
        'It skips the folders you excluded in the settings and does not look inside a repository it has already found.',
    },
    scanFailed: {
      title: 'Multi Git could not read your vault',
      body: 'Check that the vault folder still exists and that you may read it, then try again.',
    },
  },
  notices: {
    repoDisappeared: (name: string, fallback: string): string =>
      `The repository "${name}" was not found any more. Showing "${fallback}" instead.`,
    rescanFound: (count: number): string => (count === 1 ? 'Found 1 repository.' : `Found ${count} repositories.`),
    rescanNone: 'No repositories found.',
    openFolderFailed: 'Could not open the folder in the file manager.',
    saveFailed: 'Multi Git could not save its settings. Your changes stay in effect until Obsidian closes.',
  },
  settings: {
    groupRepositories: 'Repositories',
    groupGit: 'Git',
    mode: {
      name: 'Repository mode',
      desc: 'Multiple: every folder in the vault that contains a git repository is listed. Single: Multi Git works with one repository only.',
      multi: 'Multiple repositories',
      single: 'Single repository',
    },
    singlePath: {
      name: 'Repository folder',
      desc: 'The folder of the repository, relative to the vault. Leave empty to use the vault folder itself.',
      placeholder: 'Vault folder',
    },
    excluded: {
      name: 'Excluded folders',
      desc: 'Folders that Multi Git does not search, one per line, relative to the vault (for example "clients/old-project"). The Obsidian configuration folder, .trash and node_modules are always skipped.',
      placeholder: 'clients/old-project',
    },
    depth: {
      name: 'Search depth',
      desc: 'How many folder levels below the vault are searched for repositories (1 to 10).',
      invalid: 'Enter a whole number from 1 to 10.',
    },
    gitPath: {
      name: 'Git program',
      desc: 'Leave empty to find git automatically. Enter a full path if Multi Git cannot find it, or if you want to use a specific version.',
      placeholder: 'Find automatically',
      test: 'Test',
      testing: 'Testing...',
      detected: (path: string, version: string): string => `Found at ${path}, version ${version}.`,
      failed: (error: string): string => `Git could not be used: ${error}`,
      notFound: 'Git was not found on this computer.',
      checking: 'Looking for git...',
    },
    remote: {
      name: 'Remote name',
      desc: 'The name of the shared copy that Fetch, Pull and Push talk to. Almost always "origin".',
      placeholder: 'origin',
    },
  },
} as const;
