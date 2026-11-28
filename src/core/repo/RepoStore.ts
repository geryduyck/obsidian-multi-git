import { type EventArgs, TypedEmitter, type Unsubscribe } from '../../shared/emitter';
import { Debouncer, type Scheduler, windowScheduler } from '../../shared/scheduler';
import type { DetectedMerge, MergeContextRequest, MergeState } from '../conflicts/mergeContext';
import type { DiscoveryResult } from '../discovery/RepoDiscovery';
import { toGitError } from '../git/errors';
import { readFetchHeadTime, readGitDir } from '../git/fetchHead';
import type { GitCheck } from '../git/GitEnvironment';
import type { GitCommandRunner } from '../git/GitRunner';
import { OperationQueue } from '../git/OperationQueue';
import { parseStatusSummary, STATUS_SUMMARY_ARGS } from '../git/statusSummary';
import { StatusService } from '../services/StatusService';
import { headKey, summaryFromStatus } from './status';
import {
  type BranchSnapshot,
  emptyRepoState,
  type ParkedRestoreState,
  type RepoInfo,
  type RepoState,
  type RepoStatus,
  type RepoSummary,
  type StorePhase,
} from './types';

/** Events of the store (technical plan 3.8). Ids are repository ids. */
export interface RepoStoreEvents {
  /** The phase or the list of repositories changed (a scan finished with a different result). */
  reposChanged: void;
  /** The selected repository changed. `null` when there is none. */
  selectionChanged: string | null;
  statusChanged: string;
  branchesChanged: string;
  mergeStateChanged: string;
  busyChanged: string;
  /** The selected repository is gone after a rescan and `fallbackId` was selected instead. */
  repoDisappeared: { id: string; name: string; fallbackId: string };
}

export interface RepoContext {
  readonly info: RepoInfo;
  readonly runner: GitCommandRunner;
  /** Everything that changes the repository runs through this queue. */
  readonly queue: OperationQueue;
}

export interface RepoStoreOptions {
  /** Looks for git and checks its version. */
  checkGit: () => Promise<GitCheck>;
  /** Finds the repositories (bound to the current settings by the caller). */
  discover: () => Promise<DiscoveryResult>;
  createRunner: (repo: RepoInfo) => GitCommandRunner;
  /** The repository that was selected in an earlier session. */
  getInitialSelectedId?: () => string | null;
  /** Milliseconds since 1970. Replaceable for tests. */
  now?: () => number;
  /** How long a light summary stays fresh. */
  summaryTtlMs?: number;
  /** Timer access for the debounced status refresh. Replaceable for tests. */
  scheduler?: Scheduler;
  /** How long `scheduleStatusRefresh` waits for further changes. */
  statusDebounceMs?: number;
  /**
   * Reads the branches of a repository (the branch service). Without it the store knows no branches.
   * `recomputeDefault` asks for the default branch to be detected again (after a fetch, or a changed setting).
   */
  loadBranches?: (repoId: string, options: { recomputeDefault: boolean }) => Promise<BranchSnapshot>;
  /**
   * Finds out where a merge that nobody announced comes from (a terminal merge, a restart while a merge waited): the
   * conflict service reads `MERGE_HEAD`, the merge message and the parked changes. Without it such a merge is "external".
   */
  detectMergeContext?: (repoId: string, status: RepoStatus) => Promise<DetectedMerge | null>;
}

/** A short cache: opening the dropdown twice in a row does not run git twice. */
export const DEFAULT_SUMMARY_TTL_MS = 5_000;

/** Typing in a note saves it again and again: the status is read once things have been quiet for this long (technical plan 3.9). */
export const DEFAULT_STATUS_DEBOUNCE_MS = 500;

/** Light summaries are read this many at a time. */
const SUMMARY_CONCURRENCY = 4;

/** The paths of all lists, each once, in the order they first appear. */
function unionPaths(...lists: readonly (readonly string[])[]): string[] {
  return [...new Set(lists.flat())];
}

/**
 * Owns the list of repositories, which one is selected and what is known about each (technical plan 3.8).
 * Only the selected repository is refreshed in full; the dropdown asks for light summaries of the others.
 */
export class RepoStore {
  private readonly emitter = new TypedEmitter<RepoStoreEvents>();
  private readonly states = new Map<string, RepoState>();
  private readonly contexts = new Map<string, RepoContext>();
  private readonly queueSubscriptions = new Map<string, Unsubscribe>();
  private readonly summaryLoads = new Map<string, Promise<RepoSummary | null>>();
  private readonly summaryTimes = new Map<string, number>();
  /** Names of repositories seen in earlier scans, to word the "disappeared" notice. */
  private readonly knownNames = new Map<string, string>();
  private readonly statusDebouncers = new Map<string, Debouncer>();
  /** Looks for the repositories again shortly after something shows that one is gone (see `scheduleRescan`). */
  private readonly rescanDebouncer: Debouncer;
  /** Per repository: the number of the newest status read, and of the newest one that was applied. */
  private readonly statusReads = new Map<string, { started: number; applied: number }>();
  /** The same for the branch reads. */
  private readonly branchReads = new Map<string, { started: number; applied: number }>();
  /** The git folder of each repository (it never moves, so it is asked once). */
  private readonly gitDirs = new Map<string, string>();
  /** Repositories whose merge context is being looked up. */
  private readonly detecting = new Set<string>();
  private readonly now: () => number;
  private readonly summaryTtlMs: number;
  private readonly scheduler: Scheduler;
  private readonly statusDebounceMs: number;

  private currentPhase: StorePhase = 'idle';
  private currentRepos: RepoInfo[] = [];
  private currentSelectedId: string | null;
  private currentGitCheck: GitCheck | null = null;
  private currentSinglePath = '';
  private currentError = '';

  private scan: Promise<void> | null = null;
  private rescanRequested = false;
  private hasScanned = false;

  constructor(private readonly options: RepoStoreOptions) {
    this.now = options.now ?? (() => Date.now());
    this.summaryTtlMs = options.summaryTtlMs ?? DEFAULT_SUMMARY_TTL_MS;
    this.scheduler = options.scheduler ?? windowScheduler;
    this.statusDebounceMs = options.statusDebounceMs ?? DEFAULT_STATUS_DEBOUNCE_MS;
    this.rescanDebouncer = new Debouncer(
      () => {
        void this.rescan();
      },
      this.statusDebounceMs,
      this.scheduler,
    );
    this.currentSelectedId = options.getInitialSelectedId?.() ?? null;
  }

  // -- reading ---------------------------------------------------------------------------------

  get phase(): StorePhase {
    return this.currentPhase;
  }

  get repos(): readonly RepoInfo[] {
    return this.currentRepos;
  }

  get selectedRepoId(): string | null {
    return this.currentPhase === 'ready' ? this.currentSelectedId : null;
  }

  get selectedRepo(): RepoInfo | null {
    const id = this.selectedRepoId;
    return id === null ? null : (this.currentRepos.find((repo) => repo.id === id) ?? null);
  }

  /** What the last git check found (path, version, error). */
  get gitCheck(): GitCheck | null {
    return this.currentGitCheck;
  }

  /** Single mode, phase `singleNotRepo`: the folder that is not a repository. */
  get singlePath(): string {
    return this.currentSinglePath;
  }

  /** Phase `scanFailed`: what went wrong. */
  get errorMessage(): string {
    return this.currentError;
  }

  /** True while a scan runs. */
  get scanning(): boolean {
    return this.scan !== null;
  }

  getState(id: string): RepoState | undefined {
    return this.states.get(id);
  }

  getRepo(id: string): RepoInfo | undefined {
    return this.currentRepos.find((repo) => repo.id === id);
  }

  /** Subscribes to an event. Returns the function that unsubscribes. */
  on<K extends keyof RepoStoreEvents>(name: K, listener: (...args: EventArgs<RepoStoreEvents[K]>) => void): Unsubscribe {
    return this.emitter.on(name, listener);
  }

  /** Runner and queue of a repository, created on first use. */
  context(id: string): RepoContext | undefined {
    const existing = this.contexts.get(id);
    if (existing) return existing;
    const info = this.getRepo(id);
    if (!info) return undefined;

    const queue = new OperationQueue();
    const context: RepoContext = { info, runner: this.options.createRunner(info), queue };
    this.contexts.set(id, context);
    this.queueSubscriptions.set(
      id,
      queue.onChange((state) => {
        const repoState = this.states.get(id);
        if (repoState) repoState.busyLabel = state.label;
        this.emitter.emit('busyChanged', id);
      }),
    );
    return context;
  }

  // -- scanning --------------------------------------------------------------------------------

  /**
   * Checks git, scans for repositories and keeps the selection valid. A call during a running scan
   * schedules one more scan afterwards (the settings may have changed), and resolves when that one is done.
   */
  rescan(): Promise<void> {
    if (this.scan) {
      this.rescanRequested = true;
      return this.scan;
    }
    this.scan = this.runScans();
    return this.scan;
  }

  /**
   * Looks for the repositories again once things have been quiet for a moment (functional plan 4.3, "selected repo disappeared"): a
   * folder that was moved or deleted shows up as a failed read or as a vault event, and the scan then selects the first repository that
   * is left and tells the user. Many calls in a row cause one scan.
   */
  scheduleRescan(): void {
    this.rescanDebouncer.trigger();
  }

  private async runScans(): Promise<void> {
    try {
      do {
        this.rescanRequested = false;
        await this.scanOnce();
      } while (this.rescanRequested);
    } finally {
      // Cleared in the same turn as the last check, so a request can never fall between the two.
      this.scan = null;
    }
  }

  private async scanOnce(): Promise<void> {
    const before = this.fingerprint();
    const previousSelected = this.currentSelectedId;
    const hadScanned = this.hasScanned;

    let outcome: { phase: StorePhase; repos: RepoInfo[]; singlePath?: string; error?: string };
    try {
      const check = await this.options.checkGit();
      this.currentGitCheck = check;
      if (!check.ok) {
        outcome = { phase: 'gitMissing', repos: [] };
      } else {
        const result = await this.options.discover();
        if (result.status === 'rootIsRepo') outcome = { phase: 'rootIsRepo', repos: [] };
        else if (result.status === 'singleNotRepo') outcome = { phase: 'singleNotRepo', repos: [], singlePath: result.path };
        else if (result.repos.length === 0) outcome = { phase: 'noRepos', repos: [] };
        else outcome = { phase: 'ready', repos: result.repos };
      }
    } catch (error) {
      outcome = { phase: 'scanFailed', repos: [], error: error instanceof Error ? error.message : String(error) };
    }
    this.hasScanned = true;

    this.currentPhase = outcome.phase;
    this.currentRepos = outcome.repos;
    this.currentSinglePath = outcome.singlePath ?? '';
    this.currentError = outcome.error ?? '';
    this.syncStates();

    const selection = this.chooseSelection(previousSelected, hadScanned);
    this.currentSelectedId = selection.id;

    if (this.fingerprint() !== before) this.emitter.emit('reposChanged');
    if (selection.id !== previousSelected && outcome.phase === 'ready') this.emitter.emit('selectionChanged', selection.id);
    if (selection.disappeared && selection.id !== null) {
      this.emitter.emit('repoDisappeared', { id: selection.disappeared.id, name: selection.disappeared.name, fallbackId: selection.id });
    }
  }

  /** Keeps the selection when it is still there. Otherwise takes the first repository. */
  private chooseSelection(previous: string | null, hadScanned: boolean): { id: string | null; disappeared?: { id: string; name: string } } {
    if (this.currentPhase !== 'ready') return { id: previous };
    const wanted = previous;
    if (wanted !== null && this.currentRepos.some((repo) => repo.id === wanted)) return { id: wanted };
    const fallback = this.currentRepos[0]?.id ?? null;
    // Only a repository that was selected during this session counts as "disappeared". A stale
    // choice from an earlier session falls back quietly (functional plan 4.4).
    if (wanted !== null && hadScanned && this.knownNames.has(wanted)) {
      return { id: fallback, disappeared: { id: wanted, name: this.knownNames.get(wanted) ?? wanted } };
    }
    return { id: fallback };
  }

  /** Creates state for new repositories and drops it for the ones that are gone. */
  private syncStates(): void {
    const ids = new Set(this.currentRepos.map((repo) => repo.id));
    for (const repo of this.currentRepos) {
      this.knownNames.set(repo.id, repo.name);
      if (!this.states.has(repo.id)) this.states.set(repo.id, emptyRepoState());
      // A repository keeps its queue, but runners follow the (possibly moved) repository.
      const context = this.contexts.get(repo.id);
      if (context && context.info.absPath !== repo.absPath) {
        this.dropContext(repo.id);
        this.gitDirs.delete(repo.id);
      }
    }
    for (const id of [...this.states.keys()]) {
      if (ids.has(id)) continue;
      this.states.delete(id);
      this.summaryTimes.delete(id);
      this.summaryLoads.delete(id);
      this.statusReads.delete(id);
      this.branchReads.delete(id);
      this.gitDirs.delete(id);
      this.detecting.delete(id);
      this.statusDebouncers.get(id)?.cancelPending();
      this.statusDebouncers.delete(id);
      this.dropContext(id);
    }
  }

  private dropContext(id: string): void {
    this.queueSubscriptions.get(id)?.();
    this.queueSubscriptions.delete(id);
    this.contexts.delete(id);
  }

  /** Changes when the visible result of a scan changes, so an unchanged rescan does not redraw the sidebar. */
  private fingerprint(): string {
    return JSON.stringify([
      this.currentPhase,
      this.currentRepos.map((repo) => [repo.id, repo.name, repo.absPath]),
      this.currentSinglePath,
      this.currentError,
      this.currentGitCheck?.ok ?? null,
      this.currentGitCheck?.path ?? null,
      this.currentGitCheck?.error ?? null,
    ]);
  }

  // -- selection -------------------------------------------------------------------------------

  /** Selects a repository. Unknown ids are ignored. */
  select(id: string): void {
    if (this.currentPhase !== 'ready' || !this.currentRepos.some((repo) => repo.id === id)) return;
    if (id === this.currentSelectedId) return;
    this.currentSelectedId = id;
    this.emitter.emit('selectionChanged', id);
  }

  // -- summaries -------------------------------------------------------------------------------

  /** The light summary of one repository. Served from a short cache unless `force` is set. */
  loadSummary(id: string, options: { force?: boolean } = {}): Promise<RepoSummary | null> {
    const state = this.states.get(id);
    const context = this.context(id);
    if (!state || !context) return Promise.resolve(null);

    // The selected repository is read in full and kept up to date: its summary comes from that status.
    if (!options.force && state.status && state.summary && id === this.selectedRepoId) return Promise.resolve(state.summary);

    const loadedAt = this.summaryTimes.get(id);
    if (!options.force && state.summary && loadedAt !== undefined && this.now() - loadedAt < this.summaryTtlMs) {
      return Promise.resolve(state.summary);
    }
    const running = this.summaryLoads.get(id);
    if (running) return running;

    const load = context.runner
      .read(STATUS_SUMMARY_ARGS)
      .then((output) => parseStatusSummary(output))
      .then(
        (summary) => this.applySummary(id, summary, null),
        (error: unknown) => this.applySummary(id, null, toGitError(error, STATUS_SUMMARY_ARGS).kind),
      )
      .finally(() => {
        this.summaryLoads.delete(id);
      });
    this.summaryLoads.set(id, load);
    return load;
  }

  private applySummary(id: string, summary: RepoSummary | null, error: RepoState['summaryError']): RepoSummary | null {
    const state = this.states.get(id);
    if (!state) return null;
    this.summaryTimes.set(id, this.now());
    const changed = JSON.stringify(state.summary) !== JSON.stringify(summary) || state.summaryError !== error;
    const becameGone = error === 'notARepo' && state.summaryError !== error;
    state.summary = summary ?? state.summary;
    state.summaryError = error;
    if (changed) this.emitter.emit('statusChanged', id);
    // The folder or the repository is gone: one scan finds out what is left (a repository that stays broken does not scan again).
    if (becameGone) this.scheduleRescan();
    return state.summary;
  }

  /** Loads the light summaries of the given repositories (all by default), a few at a time. */
  async loadSummaries(ids: readonly string[] = this.currentRepos.map((repo) => repo.id)): Promise<void> {
    const queue = [...ids];
    const worker = async (): Promise<void> => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) await this.loadSummary(id);
    };
    await Promise.all(Array.from({ length: Math.min(SUMMARY_CONCURRENCY, queue.length) }, worker));
  }

  /**
   * Refreshes what is known about the selected repository: the full status, the branches, the list of remotes and
   * the time of the last fetch. Never fetches: Multi Git does no background or automatic fetch.
   */
  async refreshSelected(): Promise<void> {
    const id = this.selectedRepoId;
    if (id === null) return;
    await Promise.all([this.refreshStatus(id), this.refreshBranches(id), this.refreshRemotes(id), this.refreshLastFetched(id)]);
  }

  // -- branches --------------------------------------------------------------------------------

  /**
   * Reads the branches, the default branch and the parked changes of a repository and tells the listeners when
   * they changed. Never throws: when reading fails the last good data stays. Reads that overlap are fine, the
   * newest one wins.
   */
  async refreshBranches(id: string, options: { recomputeDefault?: boolean } = {}): Promise<void> {
    const state = this.states.get(id);
    const { loadBranches } = this.options;
    if (!state || !loadBranches || !this.context(id)) return;

    const counters = this.branchReads.get(id) ?? { started: 0, applied: 0 };
    this.branchReads.set(id, counters);
    counters.started += 1;
    const ticket = counters.started;

    try {
      const snapshot = await loadBranches(id, { recomputeDefault: options.recomputeDefault ?? false });
      if (ticket < counters.applied) return;
      counters.applied = ticket;
      this.applyBranches(id, snapshot);
    } catch {
      // The branch screens keep what they had; the status shows the real problem when the repository is broken.
      if (ticket > counters.applied) counters.applied = ticket;
    }
  }

  /** Tells the listeners that something about the branches changed that the store did not read (a colour, for example). */
  notifyBranchesChanged(id: string): void {
    if (this.states.has(id)) this.emitter.emit('branchesChanged', id);
  }

  /**
   * Records that restoring parked changes ended in a conflict (or, with null, that it is over). The restore is a merge
   * of its own: the merge state reads "restoring your parked changes" until it is finished or cancelled.
   */
  setParkedRestore(id: string, restore: ParkedRestoreState | null): void {
    const state = this.states.get(id);
    if (!state || JSON.stringify(state.parkedRestore) === JSON.stringify(restore)) return;
    state.parkedRestore = restore;
    if (restore) {
      state.mergeState = {
        context: 'parkedRestore',
        mineLabel: restore.branch,
        theirsLabel: restore.branch,
        source: 'started',
        files: unionPaths(state.mergeState?.files ?? [], restore.files),
      };
    } else if (state.mergeState?.context === 'parkedRestore') {
      state.mergeState = null;
    }
    this.emitter.emit('mergeStateChanged', id);
  }

  // -- merge state -----------------------------------------------------------------------------

  /** The merge or restore that waits for the user's decisions in a repository, or null. */
  getMergeState(id: string): MergeState | null {
    return this.states.get(id)?.mergeState ?? null;
  }

  /**
   * A flow tells the store that its merge stopped on conflicts: where it came from, what the sides are called, and what
   * to do once the user finished (or cancelled) it. Call it once the merge has stopped, not before it starts: a status
   * read that finds nothing in progress forgets the merge state. With null the merge state is cleared.
   */
  setMergeContext(id: string, request: MergeContextRequest | null): void {
    const state = this.states.get(id);
    if (!state) return;
    if (request === null) {
      this.clearMergeState(id);
      return;
    }
    const conflicted = state.status?.conflicted.map((file) => file.path) ?? [];
    const next: MergeState = {
      context: request.context,
      mineLabel: request.mineLabel !== undefined ? request.mineLabel : (state.status?.branch.head ?? null),
      theirsLabel: request.theirsLabel ?? null,
      source: 'started',
      files: unionPaths(state.mergeState?.files ?? [], conflicted),
    };
    if (request.onFinished) next.onFinished = request.onFinished;
    if (request.onCancelled) next.onCancelled = request.onCancelled;
    if (request.restoresParked !== undefined) next.restoresParked = request.restoresParked;
    if (request.squash) next.squash = { message: request.squash.message, headKey: state.status ? headKey(state.status.branch) : '' };
    state.mergeState = next;
    this.emitter.emit('mergeStateChanged', id);
  }

  /** Forgets the merge state (and the parked-changes restore, which is part of it) after a merge was finished or cancelled. */
  clearMergeState(id: string): void {
    const state = this.states.get(id);
    if (!state || (state.mergeState === null && state.parkedRestore === null)) return;
    state.mergeState = null;
    state.parkedRestore = null;
    this.emitter.emit('mergeStateChanged', id);
  }

  /**
   * Keeps the merge state in line with a fresh status: forgets it when nothing waits any more, adds files that came
   * into conflict, and makes up a generic state (then looks the real one up) for a merge nobody announced.
   * Returns true when it changed.
   */
  private syncMergeState(id: string, state: RepoState, status: RepoStatus): boolean {
    const conflicted = status.conflicted.map((file) => file.path);
    const current = state.mergeState;
    // A squash merge has no MERGE_HEAD: it waits for its commit until HEAD moves, also when every conflict is settled.
    const squashWaiting = current?.squash !== undefined && (current.squash.headKey === '' || current.squash.headKey === headKey(status.branch));
    const waiting = status.mergeInProgress || conflicted.length > 0 || state.parkedRestore !== null || squashWaiting;

    if (!waiting) {
      if (!current) return false;
      state.mergeState = null;
      return true;
    }
    if (current) {
      const files = unionPaths(current.files, conflicted);
      if (files.length === current.files.length) return false;
      current.files = files;
      return true;
    }

    state.mergeState = { context: 'external', mineLabel: status.branch.head, theirsLabel: null, source: 'detected', files: conflicted };
    this.lookUpMergeContext(id);
    return true;
  }

  private lookUpMergeContext(id: string): void {
    const detect = this.options.detectMergeContext;
    const status = this.states.get(id)?.status;
    if (!detect || !status || this.detecting.has(id)) return;
    this.detecting.add(id);
    detect(id, status)
      .then(
        (found) => {
          this.applyDetectedMerge(id, found);
        },
        () => undefined,
      )
      .finally(() => {
        this.detecting.delete(id);
      });
  }

  private applyDetectedMerge(id: string, found: DetectedMerge | null): void {
    const state = this.states.get(id);
    const status = state?.status;
    if (!found || !state || !status || state.mergeState?.source === 'started') return;
    const conflicted = status.conflicted.map((file) => file.path);
    if (!(status.mergeInProgress || conflicted.length > 0 || state.parkedRestore !== null)) return;

    if (found.parkedRestore) state.parkedRestore = found.parkedRestore;
    state.mergeState = {
      context: found.context,
      mineLabel: found.mineLabel !== undefined ? found.mineLabel : status.branch.head,
      theirsLabel: found.theirsLabel ?? null,
      source: 'detected',
      files: unionPaths(state.mergeState?.files ?? [], conflicted, found.parkedRestore?.files ?? []),
      ...(found.squash ? { squash: { message: found.squash.message, headKey: headKey(status.branch) } } : {}),
    };
    this.emitter.emit('mergeStateChanged', id);
  }

  private applyBranches(id: string, snapshot: BranchSnapshot): void {
    const state = this.states.get(id);
    if (!state) return;
    const changed =
      JSON.stringify([state.branches, state.defaultBranch, state.parked]) !== JSON.stringify([snapshot.listing, snapshot.defaultBranch, snapshot.parked]);
    state.branches = snapshot.listing;
    state.defaultBranch = snapshot.defaultBranch;
    state.parked = snapshot.parked;
    if (changed) this.emitter.emit('branchesChanged', id);
  }

  // -- full status -----------------------------------------------------------------------------

  /**
   * Reads the full status of a repository and tells the listeners when it changed. Never throws: a
   * failure is recorded in `summaryError` and the last good status stays. Reads that overlap are fine,
   * the newest one wins, so a slow read can never put old data back.
   */
  async refreshStatus(id: string): Promise<RepoStatus | null> {
    const state = this.states.get(id);
    const context = this.context(id);
    if (!state || !context) return null;

    const counters = this.statusReads.get(id) ?? { started: 0, applied: 0 };
    this.statusReads.set(id, counters);
    counters.started += 1;
    const ticket = counters.started;

    try {
      const status = await new StatusService(context.runner).read();
      if (ticket < counters.applied) return state.status;
      counters.applied = ticket;
      return this.applyStatus(id, status);
    } catch (error) {
      if (ticket < counters.applied) return state.status;
      counters.applied = ticket;
      this.applyStatusError(id, toGitError(error).kind);
      return state.status;
    }
  }

  /** Reads the status once changes have stopped coming in (vault events call this for every saved note). */
  scheduleStatusRefresh(id: string): void {
    if (!this.states.has(id)) return;
    let debouncer = this.statusDebouncers.get(id);
    if (!debouncer) {
      debouncer = new Debouncer(
        () => {
          void this.refreshStatus(id);
        },
        this.statusDebounceMs,
        this.scheduler,
      );
      this.statusDebouncers.set(id, debouncer);
    }
    debouncer.trigger();
  }

  /**
   * Compares what HEAD points to, and whether a merge waits, with what the last status saw and reads the status again when
   * they differ: a commit, a branch switch or a merge started outside Obsidian (technical plan 3.9, functional plan 15; a
   * merge that stops on conflicts does not move HEAD). Returns whether it did.
   */
  async refreshIfHeadChanged(id: string | null = this.selectedRepoId): Promise<boolean> {
    if (id === null) return false;
    const state = this.states.get(id);
    const context = this.context(id);
    if (!state || !context) return false;

    const service = new StatusService(context.runner);
    let current: string;
    let merging: boolean;
    try {
      [current, merging] = await Promise.all([service.readHeadKey(), service.readMergeInProgress()]);
    } catch {
      return false;
    }
    if (state.status && headKey(state.status.branch) === current && state.status.mergeInProgress === merging) return false;
    await this.refreshStatus(id);
    return true;
  }

  /**
   * What to do when the user comes back (the window got the focus, the sidebar became visible): a commit or switch
   * made elsewhere shows up through HEAD; a branch made, deleted or fetched elsewhere does not, so the branches are
   * read again when HEAD did not move.
   */
  async refreshAfterAbsence(id: string | null = this.selectedRepoId): Promise<void> {
    if (id === null) return;
    if (!(await this.refreshIfHeadChanged(id))) await this.refreshBranches(id);
  }

  private applyStatus(id: string, status: RepoStatus): RepoStatus {
    const state = this.states.get(id);
    if (!state) return status;
    const summary = summaryFromStatus(status);
    const changed =
      JSON.stringify(state.status) !== JSON.stringify(status) || JSON.stringify(state.summary) !== JSON.stringify(summary) || state.summaryError !== null;
    let mergeChanged = state.mergeInProgress !== status.mergeInProgress;
    // A commit or a switch (also one made in a terminal) changes what the branch screens show.
    const headMoved = state.status !== null && headKey(state.status.branch) !== headKey(status.branch);

    state.status = status;
    state.summary = summary;
    state.summaryError = null;
    state.mergeInProgress = status.mergeInProgress;
    if (this.syncMergeState(id, state, status)) mergeChanged = true;
    this.summaryTimes.set(id, this.now());
    if (changed) this.emitter.emit('statusChanged', id);
    if (mergeChanged) this.emitter.emit('mergeStateChanged', id);
    if (headMoved) void this.refreshBranches(id);
    return status;
  }

  private applyStatusError(id: string, kind: RepoState['summaryError']): void {
    const state = this.states.get(id);
    if (!state || state.summaryError === kind) return;
    state.summaryError = kind;
    this.emitter.emit('statusChanged', id);
    // The folder or the repository is gone: one scan finds out what is left (a repository that stays broken does not scan again).
    if (kind === 'notARepo') this.scheduleRescan();
  }

  /** Reads the names of the configured remotes (`git remote`). The sync buttons are switched off when there is none. */
  async refreshRemotes(id: string): Promise<void> {
    const state = this.states.get(id);
    const context = this.context(id);
    if (!state || !context) return;
    try {
      const output = await context.runner.read(['remote']);
      const remotes = output.split('\n').map((line) => line.trim()).filter(Boolean);
      if (JSON.stringify(remotes) !== JSON.stringify(state.remotes)) {
        state.remotes = remotes;
        this.emitter.emit('statusChanged', id);
      }
    } catch {
      // Without the list of remotes the sync buttons stay as they are; the summary reports the real problem.
    }
  }

  /**
   * Reads when the remote was last fetched from the modification time of `.git/FETCH_HEAD`, so a fetch made in a
   * terminal counts. `fallback` (milliseconds since 1970) is used when there is no `FETCH_HEAD`, for example the
   * time of the fetch that just ran; otherwise the value that is known stays.
   */
  async refreshLastFetched(id: string, fallback: number | null = null): Promise<void> {
    const state = this.states.get(id);
    const context = this.context(id);
    if (!state || !context) return;

    let gitDir = this.gitDirs.get(id) ?? null;
    if (gitDir === null) {
      gitDir = await readGitDir(context.runner, context.info.absPath);
      if (gitDir !== null) this.gitDirs.set(id, gitDir);
    }
    const modified = gitDir === null ? null : await readFetchHeadTime(gitDir);
    const next = modified ?? fallback ?? state.lastFetchedAt;
    if (next === state.lastFetchedAt) return;
    state.lastFetchedAt = next;
    this.emitter.emit('statusChanged', id);
  }

  /** Removes every listener and subscription. */
  destroy(): void {
    for (const debouncer of this.statusDebouncers.values()) debouncer.cancelPending();
    this.statusDebouncers.clear();
    this.rescanDebouncer.cancelPending();
    for (const unsubscribe of this.queueSubscriptions.values()) unsubscribe();
    this.queueSubscriptions.clear();
    this.emitter.clear();
  }
}
