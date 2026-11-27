import type { RemoteBranch, RepoInfo } from '../../src/core/repo/types';
import type { ChangesApi } from '../../src/core/services/ChangesService';
import type { ConflictFileInfo } from '../../src/core/services/ConflictService';
import type { DiffRequest } from '../../src/core/services/DiffService';
import type { ReviewDetails, ReviewList } from '../../src/core/services/ReviewService';
import type { SyncActivity } from '../../src/core/services/SyncService';
import type { ConfirmOptions, ConfirmResult } from '../../src/ui/modals/ConfirmModal';
import type { BranchActionsApi, BranchColoursApi, ChangesSettings, ConflictsApi, MergeApi, PendingSwitchApi, ReviewsApi, SidebarHost, SyncApi } from '../../src/ui/sidebar/SidebarHost';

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
    createBranch: (id) => {
      fake.branchCalls.push(`create:${id ?? ''}`);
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
