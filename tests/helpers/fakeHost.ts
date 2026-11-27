import type { RepoInfo } from '../../src/core/repo/types';
import type { ChangesApi } from '../../src/core/services/ChangesService';
import type { DiffRequest } from '../../src/core/services/DiffService';
import type { ConfirmOptions, ConfirmResult } from '../../src/ui/modals/ConfirmModal';
import type { ChangesSettings, SidebarHost } from '../../src/ui/sidebar/SidebarHost';

/** The Changes-tab members of a `SidebarHost`, with everything recorded. Spread it into a host and use the recorders in assertions. */
export interface FakeChangesHost {
  members: Pick<
    SidebarHost,
    'changes' | 'getChangesSettings' | 'setAskStageAllOnCommit' | 'confirm' | 'notify' | 'openDiff' | 'openFile' | 'createBranch'
  >;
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
  const fake: FakeChangesHost = {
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

  fake.members = {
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
    createBranch: null,
  };
  return fake;
}
