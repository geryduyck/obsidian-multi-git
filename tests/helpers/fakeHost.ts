import type { RemoteBranch, RepoInfo } from '../../src/core/repo/types';
import type { ChangesApi } from '../../src/core/services/ChangesService';
import type { ConflictFileInfo } from '../../src/core/services/ConflictService';
import type { DiffRequest } from '../../src/core/services/DiffService';
import { type CommitDetails, type CommitFiles, type GraphCommit, GraphSession } from '../../src/core/services/GraphService';
import type { ReviewDetails, ReviewList } from '../../src/core/services/ReviewService';
import type { SyncActivity } from '../../src/core/services/SyncService';
import type { ConfirmOptions, ConfirmResult } from '../../src/ui/modals/ConfirmModal';
import type { BranchActionsApi, BranchColoursApi, ChangesSettings, ConflictsApi, HistoryApi, MergeApi, PendingSwitchApi, ReviewsApi, SidebarHost, SyncApi } from '../../src/ui/sidebar/SidebarHost';

/** The Changes-tab members of a `SidebarHost`, with everything recorded. Spread it into a host and use the recorders in assertions. */
export interface FakeChangesHost {
  members: Pick<
    SidebarHost,
    | 'changes'
    | 'getChangesSettings'
    | 'setAskStageAllOnCommit'
    | 'confirm'
    | 'notify'
    | 'openDiff'
    | 'openFile'
    | 'createBranch'
    | 'branchActions'
    | 'merge'
    | 'reviews'
    | 'colours'
    | 'pendingSwitch'
    | 'sync'
    | 'conflicts'
    | 'history'
    | 'copyText'
    | 'getRemoteName'
  >;
  /** Branch actions that were asked for, in call order: `switch:feature/x`, `create:project`, `delete:feature/x`, ... */
  branchCalls: string[];
  /** `merge:feature/x` for every merge into main that was asked for. */
  mergeCalls: string[];
  /** `list:project`, `details:project:feature/x`, `request:project:feature/x`, `changes:...`, `approve:...` in call order. */
  reviewCalls: string[];
  /** What the review list says (`reviews.list`). Empty by default. */
  reviewList: ReviewList;
  /** What "View changes" reads, by branch name. A branch without an entry fails to load. */
  reviewDetails: Record<string, ReviewDetails>;
  /** Makes the next `reviews.list` call fail. */
  reviewListFails: boolean;
  /**
   * What the History tab reads. `commits` is what `git log --all` would give (newest first, a commit before its parents), the
   * pages are cut from it by the real `GraphSession` (so the layout is the real one). `currentCommits` is the same for "Current
   * branch only" (`commits` when null).
   */
  history: {
    commits: GraphCommit[];
    currentCommits: GraphCommit[] | null;
    pageSize: number;
    /** `open:project:all`, `page:project:<skip>:<limit>`, `details:project:<sha>`, `files:project:<sha>` in call order. */
    calls: string[];
    /** Details by commit id. A commit without an entry gets plain details made from the commit. */
    details: Record<string, CommitDetails>;
    /** Files by commit id. A commit without an entry has no files. */
    files: Record<string, CommitFiles>;
    /** Makes every read of a page fail while true. */
    pagesFail: boolean;
    /** Makes the reads of a page after the first one fail while true. */
    laterPagesFail: boolean;
    detailsFail: boolean;
    filesFail: boolean;
    /** Every session that was opened, in order. */
    sessions: GraphSession[];
  };
  /** What was put on the clipboard. */
  copied: string[];
  /** Makes copying fail. */
  copyFails: boolean;
  /** Colours by branch name (`colourOf`). Branches without an entry have the neutral colour. */
  colours: Record<string, string>;
  /** The switch that waits for a commit, as the panel sees it. Set it and call `pendingChanged()`. */
  pending: { target: string; kind?: 'switch' | 'pull' | 'merge' } | null;
  pendingChanged(): void;
  cancelled: string[];
  /** The network action that runs now, as the sync buttons see it. Set it and call `activityChanged()`. */
  activity: SyncActivity | null;
  activityChanged(): void;
  /** `fetch:project`, `pull:project`, `push:project`, `cancel:project` in call order. */
  syncCalls: string[];
  /** `open:project:a.md`, `keepMine:project:a.md`, `finish:project:message`, `cancel:project` in call order. */
  conflictCalls: string[];
  /** What the conflict list says (`conflicts.list`). Empty by default: every file is treated as "both modified". */
  conflictFiles: ConflictFileInfo[];
  /** `stage:a.md`, `commit:message`, ... in call order. */
  calls: string[];
  settings: ChangesSettings;
  /** What the next confirmation answers. */
  answer: ConfirmResult;
  confirmations: ConfirmOptions[];
  notices: string[];
  diffs: DiffRequest[];
  opened: string[];
}

/** A fake for the part of the host that the Changes tab uses. The changes service only records what it was asked. */
export function createFakeChangesHost(): FakeChangesHost {
  const pendingListeners = new Set<() => void>();
  const activityListeners = new Set<() => void>();
  const fake: FakeChangesHost = {
    activity: null,
    activityChanged: () => {
      for (const listener of [...activityListeners]) listener();
    },
    syncCalls: [],
    conflictCalls: [],
    conflictFiles: [],
    branchCalls: [],
    mergeCalls: [],
    reviewCalls: [],
    reviewList: { status: 'ok', main: 'main', remote: 'origin', me: { name: 'Rob Reviewer', email: 'rob.reviewer@example.test' }, branches: [] },
    reviewDetails: {},
    reviewListFails: false,
    colours: {},
    history: {
      commits: [],
      currentCommits: null,
      pageSize: 200,
      calls: [],
      details: {},
      files: {},
      pagesFail: false,
      laterPagesFail: false,
      detailsFail: false,
      filesFail: false,
      sessions: [],
    },
    copied: [],
    copyFails: false,
    pending: null,
    pendingChanged: () => {
      for (const listener of [...pendingListeners]) listener();
    },
    cancelled: [],
    calls: [],
    settings: { confirmDiscard: true, askStageAllOnCommit: true },
    answer: { confirmed: true, remember: false },
    confirmations: [],
    notices: [],
    diffs: [],
    opened: [],
    members: undefined as never,
  };

  const paths = (files: readonly { path: string }[]): string => files.map((file) => file.path).join(',');
  const changes: ChangesApi = {
    stage: (_id, files) => {
      fake.calls.push(`stage:${paths(files)}`);
      return Promise.resolve();
    },
    unstage: (_id, files) => {
      fake.calls.push(`unstage:${paths(files)}`);
      return Promise.resolve();
    },
    stageAll: () => {
      fake.calls.push('stageAll');
      return Promise.resolve();
    },
    unstageAll: () => {
      fake.calls.push('unstageAll');
      return Promise.resolve();
    },
    discard: (_id, files) => {
      fake.calls.push(`discard:${paths(files)}`);
      return Promise.resolve({ restored: files.map((file) => file.path), deleted: [], skipped: [] });
    },
    commit: (_id, message) => {
      fake.calls.push(`commit:${message}`);
      return Promise.resolve({ sha: 'abc1234' });
    },
    stageAllAndCommit: (_id, message) => {
      fake.calls.push(`stageAllAndCommit:${message}`);
      return Promise.resolve({ sha: 'abc1234' });
    },
  };

  const branchActions: BranchActionsApi = {
    switchTo: (_id, branch) => {
      fake.branchCalls.push(`switch:${branch}`);
      return Promise.resolve();
    },
    checkoutRemote: (_id, branch: RemoteBranch) => {
      fake.branchCalls.push(`checkout:${branch.remote}/${branch.name}`);
      return Promise.resolve();
    },
    createBranch: (id, options) => {
      fake.branchCalls.push(`create:${id ?? ''}${options?.from ? `@${options.from.sha}` : ''}`);
      return Promise.resolve();
    },
    renameBranch: (_id, branch) => {
      fake.branchCalls.push(`rename:${branch}`);
      return Promise.resolve();
    },
    changeColour: (_id, branch) => {
      fake.branchCalls.push(`colour:${branch}`);
      return Promise.resolve();
    },
    deleteBranch: (_id, branch) => {
      fake.branchCalls.push(`delete:${branch}`);
      return Promise.resolve();
    },
  };
  const merge: MergeApi = {
    mergeIntoMain: (_id, branch) => {
      fake.mergeCalls.push(`merge:${branch}`);
      return Promise.resolve();
    },
  };
  const reviews: ReviewsApi = {
    list: (id) => {
      fake.reviewCalls.push(`list:${id}`);
      return fake.reviewListFails ? Promise.reject(new Error('git failed')) : Promise.resolve(fake.reviewList);
    },
    details: (id, branch) => {
      fake.reviewCalls.push(`details:${id}:${branch}`);
      const found = fake.reviewDetails[branch];
      return found ? Promise.resolve(found) : Promise.reject(new Error('not found'));
    },
    requestReview: (id, branch) => {
      fake.reviewCalls.push(`request:${id}:${branch}`);
      return Promise.resolve();
    },
    requestChanges: (id, branch) => {
      fake.reviewCalls.push(`changes:${id}:${branch}`);
      return Promise.resolve();
    },
    approve: (id, branch) => {
      fake.reviewCalls.push(`approve:${id}:${branch}`);
      return Promise.resolve();
    },
  };
  const colours: BranchColoursApi = {
    colourOf: (_id, branch) => (branch === null ? null : (fake.colours[branch] ?? null)),
    colourOfRemote: (_id, ref) => fake.colours[ref.slice(ref.indexOf('/') + 1)] ?? null,
  };
  const history: HistoryApi = {
    open: (id, options) => {
      fake.history.calls.push(`open:${id}:${options.scope}`);
      const all = options.scope === 'current' ? (fake.history.currentCommits ?? fake.history.commits) : fake.history.commits;
      const session = new GraphSession(
        (skip, limit) => {
          fake.history.calls.push(`page:${id}:${skip}:${limit}`);
          if (fake.history.pagesFail || (fake.history.laterPagesFail && skip > 0)) return Promise.reject(new Error('git failed'));
          return Promise.resolve(all.slice(skip, skip + limit));
        },
        { pageSize: fake.history.pageSize, main: 'main' },
      );
      fake.history.sessions.push(session);
      return session;
    },
    details: (id, sha) => {
      fake.history.calls.push(`details:${id}:${sha}`);
      if (fake.history.detailsFail) return Promise.reject(new Error('git failed'));
      const found = fake.history.details[sha];
      if (found) return Promise.resolve(found);
      const commit = [...fake.history.commits, ...(fake.history.currentCommits ?? [])].find((entry) => entry.sha === sha);
      return Promise.resolve({
        sha,
        parents: commit?.parents ?? [],
        authorName: commit?.authorName ?? '',
        authorEmail: commit?.authorEmail ?? '',
        at: commit?.at ?? 0,
        subject: commit?.subject ?? '',
        body: '',
        review: null,
      });
    },
    files: (id, commit) => {
      fake.history.calls.push(`files:${id}:${commit.sha}`);
      if (fake.history.filesFail) return Promise.reject(new Error('git failed'));
      return Promise.resolve(fake.history.files[commit.sha] ?? { base: commit.parents[0] ?? null, merge: commit.parents.length > 1, files: [] });
    },
  };
  const pendingSwitch: PendingSwitchApi = {
    get: () => fake.pending,
    cancel: (id) => {
      fake.cancelled.push(id);
    },
    onChange: (listener) => {
      pendingListeners.add(listener);
      return () => {
        pendingListeners.delete(listener);
      };
    },
  };

  const sync: SyncApi = {
    fetch: (id) => {
      fake.syncCalls.push(`fetch:${id ?? ''}`);
      return Promise.resolve();
    },
    pull: (id) => {
      fake.syncCalls.push(`pull:${id ?? ''}`);
      return Promise.resolve();
    },
    push: (id) => {
      fake.syncCalls.push(`push:${id ?? ''}`);
      return Promise.resolve();
    },
    cancel: (id) => {
      fake.syncCalls.push(`cancel:${id}`);
    },
    activity: () => fake.activity,
    onActivityChange: (listener) => {
      activityListeners.add(listener);
      return () => {
        activityListeners.delete(listener);
      };
    },
  };

  const conflicts: ConflictsApi = {
    list: () => Promise.resolve(fake.conflictFiles),
    open: (id, path) => {
      fake.conflictCalls.push(`open:${id}:${path}`);
    },
    keepMine: (id, path) => {
      fake.conflictCalls.push(`keepMine:${id}:${path}`);
      return Promise.resolve(true);
    },
    useTheirs: (id, path) => {
      fake.conflictCalls.push(`useTheirs:${id}:${path}`);
      return Promise.resolve(true);
    },
    defaultMessage: () => Promise.resolve("Merge branch 'feature/intro'"),
    finish: (id, message) => {
      fake.conflictCalls.push(`finish:${id}:${message}`);
      return Promise.resolve(true);
    },
    cancel: (id) => {
      fake.conflictCalls.push(`cancel:${id}`);
      return Promise.resolve(true);
    },
  };

  fake.members = {
    sync,
    conflicts,
    branchActions,
    merge,
    reviews,
    colours,
    pendingSwitch,
    history,
    copyText: (text) => {
      if (fake.copyFails) return Promise.reject(new Error('no clipboard'));
      fake.copied.push(text);
      return Promise.resolve();
    },
    getRemoteName: () => 'origin',
    changes,
    getChangesSettings: () => fake.settings,
    setAskStageAllOnCommit: (ask) => {
      fake.settings = { ...fake.settings, askStageAllOnCommit: ask };
    },
    confirm: (options) => {
      fake.confirmations.push(options);
      return Promise.resolve(fake.answer);
    },
    notify: (message) => {
      fake.notices.push(message);
    },
    openDiff: (request) => {
      fake.diffs.push(request);
    },
    openFile: (repo: RepoInfo, repoPath: string) => {
      fake.opened.push(`${repo.id}:${repoPath}`);
    },
    createBranch: () => {
      fake.branchCalls.push('create-from-commit-box');
    },
  };
  return fake;
}
