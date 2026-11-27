import type { RemoteBranch, RepoInfo } from '../../src/core/repo/types';
import type { ChangesApi } from '../../src/core/services/ChangesService';
import type { DiffRequest } from '../../src/core/services/DiffService';
import type { ConfirmOptions, ConfirmResult } from '../../src/ui/modals/ConfirmModal';
import type { BranchActionsApi, BranchColoursApi, ChangesSettings, PendingSwitchApi, SidebarHost } from '../../src/ui/sidebar/SidebarHost';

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
    | 'colours'
    | 'pendingSwitch'
    | 'getRemoteName'
  >;
  /** Branch actions that were asked for, in call order: `switch:feature/x`, `create:project`, `delete:feature/x`, ... */
  branchCalls: string[];
  /** Colours by branch name (`colourOf`). Branches without an entry have the neutral colour. */
  colours: Record<string, string>;
  /** The switch that waits for a commit, as the panel sees it. Set it and call `pendingChanged()`. */
  pending: { target: string } | null;
  pendingChanged(): void;
  cancelled: string[];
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
  const fake: FakeChangesHost = {
    branchCalls: [],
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

  fake.members = {
    branchActions,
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
