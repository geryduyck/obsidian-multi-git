# Multi Git

Multi Git is an Obsidian plugin for vaults that hold more than one git repository. It finds every repository in your vault, lets you pick one from a dropdown, and manages it from a friendly sidebar on the right: changes and commits, branches, history, reviews and merge conflicts, in plain words.

A typical vault is one client, and each sub-folder is a project with its own repository. Multi Git works with the `git` that is installed on your computer and with the credentials you already use. It never talks to GitHub, Azure DevOps or GitLab, and it never asks for a password or a token.

## Requirements

- Obsidian 1.14.4 or later, on the desktop (Windows, macOS or Linux). The plugin is desktop only.
- `git` installed on your computer. If Multi Git cannot find it, the sidebar says so and the settings let you enter the path.
- Repositories and their remotes are created outside Obsidian (for example with `git clone`). Multi Git does not create repositories or add remotes.

## Install

Multi Git is not in the community plugin list yet. To install a build:

1. Build it: run `npm install` and `npm run release` in this folder (see [Development](#development)). It checks everything and writes the three files into `release/multi-git/`. (`npm run build` alone builds `main.js` and `styles.css` in the project folder.)
2. Copy `main.js`, `manifest.json` and `styles.css` into `<your vault>/.obsidian/plugins/multi-git/`. Create the folder if it does not exist.
3. In Obsidian, open Settings, Community plugins, turn on Multi Git.
4. Open the sidebar with the git branch icon in the ribbon, or run the command "Open Multi Git".

## The ideas, in plain words

| Word | What it means |
|---|---|
| Repository | A project folder whose history is tracked. Multi Git lists every one it finds in the vault. |
| Main | The shared, approved version of the project (usually `main` or `master`). Branches are always compared with it. |
| Branch | A separate line of work, so related changes stay together. Every branch has its own colour, shown everywhere. |
| Changes | Files you edited since the last save point. You choose which ones go into the next save point (staged). |
| Commit | A save point with a short description of what you changed. |
| Parked changes | Unfinished changes put aside on one branch. They come back by themselves when you return to that branch. |
| Fetch, Pull, Push | Fetch checks the shared copy for news without touching your files. Pull brings colleagues' work into your branch. Push sends your save points to the shared copy. |
| Review | A colleague's branch on the shared copy that is not in main yet. You can look at it, test it, ask for changes or approve it. Reviews use notes stored in git itself, so they work with any remote. |
| Conflict | You and someone else changed the same part of a file. Multi Git shows both versions side by side and you choose; you never have to read conflict markers. |

## The sidebar

At the top: the repository dropdown (type to filter when you have more than seven), the branch chip with the branch colour and the counters of commits waiting to come in or go out, and the Fetch, Pull and Push buttons with refresh and a menu (rescan, open the folder, settings). Below that, four tabs:

- **Changes**: staged and unstaged files, as a list or a folder tree. Stage, unstage, discard (with a confirmation) or open a file; click a file for a side-by-side comparison. The commit box at the bottom names the branch it commits to and warns you when that is main. Cmd or Ctrl and Enter commits.
- **Branches**: local branches with how far each is from main and from the shared copy, parked changes, and the remote branches. Create, switch, rename, change colour, delete, merge into main or request a review from the row menu.
- **History**: the graph of all branches (or only the current one), newest first, read in pages as you scroll. Choose a commit for its message and changed files; right click for "Create branch from here" or "Copy commit hash". Review notes show with their own icon.
- **Reviews**: incoming and outgoing branches, and approved ones that are still on the shared copy. Each card offers View changes, Check out to test, Request changes and Approve. The list is as fresh as the last fetch, which the tab shows.

When a merge, a pull or a restore of parked changes ends in conflicts, a banner takes the place of the Changes tab, with Keep mine, Use theirs or Decide per section for each file, then Finish or Cancel. The resolver opens in the main area with word-level highlighting.

Switching branch, pulling or merging with unfinished changes asks what to do: commit first, park the changes and go on, or cancel.

## Other places

- The status bar shows the repository and the coloured branch of the open note; a click opens the sidebar.
- The folder menu in the file explorer has "Multi Git: new branch here" and "Multi Git: show in Multi Git" for folders inside a repository.

## Commands

Every command has a stable id and can be given a hotkey in Obsidian's settings.

| Command | Id |
|---|---|
| Open Multi Git | `multi-git:open` |
| Rescan repositories | `multi-git:rescan` |
| Commit | `multi-git:commit` |
| New branch | `multi-git:new-branch` |
| Switch branch | `multi-git:switch-branch` |
| Fetch | `multi-git:fetch` |
| Pull | `multi-git:pull` |
| Push | `multi-git:push` |
| Merge current branch into main | `multi-git:merge-into-main` |
| Request review | `multi-git:request-review` |

## Settings

| Setting | Default | What it does |
|---|---|---|
| Repository mode | Multiple repositories | Multiple lists every repository in the vault (the vault folder itself must not be one). Single works with one repository. |
| Repository folder | The vault folder | Single mode only: the folder of the repository, relative to the vault. |
| Excluded folders | None | Folders that are not searched, one per line. The Obsidian configuration folder, `.trash` and `node_modules` are always skipped. |
| Search depth | 4 | How many levels below the vault are searched (1 to 10). |
| Git program | Find automatically | A full path to git, with a Test button. |
| Remote name | `origin` | The shared copy that Fetch, Pull, Push and Reviews use. |
| Branch colours | Ten built-in colours | The colours new branches take in turn, as hex codes, one per line. |
| Main branch per repository | Detected | Only needed when Multi Git picks the wrong main branch: `folder: branch`, one per line. |
| Confirm before discarding | On | Ask before your changes to a file are thrown away. |
| Ask before "Stage all and commit" | On | Ask when you commit with nothing staged. |
| History page size | 200 | How many commits the History tab reads at a time (20 to 1000). |

## Safety

- Multi Git never force pushes, never runs a hard reset and never rebases. Pull always merges.
- Anything that can lose work asks first, and lists what is affected: discarding changes, deleting a branch (a warning says how many save points it holds that main does not have), deleting a branch on the shared copy, cancelling a merge.
- The main branch and the branch you are on cannot be deleted. Main cannot be renamed.
- Unfinished changes are parked, never dropped. Parked changes stay parked when restoring them clashes with something.
- Open notes are saved before git changes files, and operations on one repository run one at a time.
- Git runs without prompts, so a missing credential fails with a message instead of hanging. Multi Git makes no network calls of its own.

## Accessibility

Every control is a native button or field with a name. The tabs follow the usual keyboard pattern (Left, Right, Home and End), lists and popovers open with the arrow keys and close with Escape, dialogs keep the focus inside and give it back when they close, and busy states, errors and results are announced to screen readers. Colours are never the only signal: file status has a letter and a word, and a branch colour always sits next to the branch name. Spinners stand still when your system asks for reduced motion.

## Limitations

Multi Git version 0.1 does not do the following:

- Hosting platform features: real pull requests, comments, votes. Reviews work through git only.
- Mobile. The plugin is desktop only.
- Rebase, cherry-pick, interactive history editing and force push.
- Submodule management, git LFS management and managing tags (tags are shown, not edited).
- Creating repositories or adding remotes, and credential management.
- Automatic or scheduled fetch and commit. Everything happens when you ask.

## Development

Needs Node 22.22.2 or later. Everything runs from the repository root.

| Command | What it does |
|---|---|
| `npm install` | Installs the dependencies (pinned to exact versions) |
| `npm run dev` | Builds in watch mode; with `MGIT_TEST_VAULT` set to a vault made by `scripts/make-test-vault.mjs`, copies the build into that vault after every change |
| `npm run build` | Production build of `main.js` and `styles.css` |
| `npm run typecheck`, `npm run lint`, `npm test` | TypeScript, ESLint (zero warnings) and the Vitest suite |
| `npm run check:safety` | Fails when `src/` contains a forbidden git operation, a DOM or logging API that is not allowed, an em dash or an American spelling in the strings |
| `npm run check` | All of the above, in order |
| `npm run test:perf` | Times discovery, the first history page and the status on large generated repositories (not part of `npm test`) |
| `npm run release` | Runs `npm run check`, then copies `main.js`, `manifest.json` and `styles.css` into `release/multi-git/` and prints their sizes |

To try the plugin without touching a real vault: `node scripts/make-test-vault.mjs ~/mgit-test-vault`, open that folder as a vault in Obsidian, then `MGIT_TEST_VAULT=~/mgit-test-vault npm run dev`.

The plans are in `dev/`: the functional plan (what to build), the technical plan (how) and the development instructions.
