import type { CancelResult, FinishResult } from '../../src/core/services/ConflictService';
import { type MergeChoiceRequest, type MergeChoices, MergeFlow, type MergeOutcome, type MergeUi, type PullFirstRequest } from '../../src/core/services/MergeFlow';
import { MergeService } from '../../src/core/services/MergeService';
import type { GuardChoice, GuardRequest } from '../../src/core/services/SwitchFlow';
import { commitFile } from './gitFixtures';
import { createSyncFixture, type SyncFixture, type SyncFixtureOptions } from './syncFixture';

export const ID = 'project';

export interface MergeFixture extends SyncFixture {
  mergeService: MergeService;
  mergeFlow: MergeFlow;
  /**
   * Makes a branch with one commit per entry (`[path, content]`), starting at the current branch, and returns to the branch you were
   * on. Returns the commit ids, oldest first.
   */
  branchWith(name: string, commits: readonly (readonly [string, string])[]): string[];
}

export async function createMergeFixture(options: SyncFixtureOptions = {}): Promise<MergeFixture> {
  const f = await createSyncFixture(options);
  const beforeWorkingTreeChange = (repo: { id: string }): Promise<void> => {
    f.flushed.push(repo.id);
    return Promise.resolve();
  };
  const mergeService = new MergeService({ store: f.store, labels: { merge: 'Merging', abort: 'Taking the merge back' }, beforeWorkingTreeChange });
  const mergeFlow = new MergeFlow({
    store: f.store,
    merge: mergeService,
    switchFlow: f.switchFlow,
    sync: f.sync,
    branches: f.branches,
    parked: f.parked,
    getRemoteName: () => 'origin',
    beforeWorkingTreeChange,
  });
  return {
    ...f,
    mergeService,
    mergeFlow,
    branchWith: (name, commits) => {
      const start = f.git('branch', '--show-current');
      f.git('switch', '-c', name);
      const ids = commits.map(([path, content]) => commitFile(f.sandbox, f.dir, path, content, `Add ${path} on ${name}`));
      f.git('switch', start === '' ? '--detach' : start);
      return ids;
    },
  };
}

/** The choices of the dialog with everything at its default, or with changes. */
export function choices(patch: Partial<MergeChoices> = {}): MergeChoices {
  return { style: 'commit', message: '', push: true, deleteBranch: false, deleteRemoteBranch: false, ...patch };
}

export interface FakeMergeUi extends MergeUi {
  requests: MergeChoiceRequest[];
  guards: GuardRequest[];
  pullQuestions: PullFirstRequest[];
  commitFirstCalls: number;
}

export interface FakeMergeUiOptions {
  /** What the dialog answers: the choices, a function of what it was shown (for example to read the defaults), or null for "closed". */
  choose?: MergeChoices | null | ((request: MergeChoiceRequest) => MergeChoices | null);
  /** Answers to the question about uncommitted changes, one per question. Without one the answer is "cancel". */
  guard?: GuardChoice[];
  /** The answer to "pull main first?". */
  pullFirst?: boolean;
  /** Runs while the dialog is open (a colleague pushes in the meantime, for example). */
  whileChoosing?: () => void;
  commitFirst?: (repoId: string) => Promise<boolean>;
}

export function fakeMergeUi(options: FakeMergeUiOptions = {}): FakeMergeUi {
  const answers = [...(options.guard ?? [])];
  const ui: FakeMergeUi = {
    requests: [],
    guards: [],
    pullQuestions: [],
    commitFirstCalls: 0,
    choose: (request) => {
      ui.requests.push(request);
      options.whileChoosing?.();
      const chosen = options.choose === undefined ? choices() : options.choose;
      return Promise.resolve(typeof chosen === 'function' ? chosen(request) : chosen);
    },
    guard: (request) => {
      ui.guards.push(request);
      return Promise.resolve(answers.shift() ?? 'cancel');
    },
    commitFirst: (repoId) => {
      ui.commitFirstCalls += 1;
      return options.commitFirst ? options.commitFirst(repoId) : Promise.resolve(true);
    },
    askPullFirst: (request) => {
      ui.pullQuestions.push(request);
      return Promise.resolve(options.pullFirst ?? false);
    },
  };
  return ui;
}

/** The outcome of the merge flow as the follow-up of a finished or cancelled merge delivers it. */
export function mergeOutcomeOf(result: FinishResult | CancelResult): MergeOutcome {
  const outcome = result.kind === 'merge' ? result.followUp?.merge : undefined;
  if (!outcome) throw new Error('The merge flow did not report an outcome.');
  return outcome;
}
