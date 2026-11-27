import { type EventArgs, TypedEmitter, type Unsubscribe } from '../../shared/emitter';
import type { DiscoveryResult } from '../discovery/RepoDiscovery';
import { toGitError } from '../git/errors';
import type { GitCheck } from '../git/GitEnvironment';
import type { GitCommandRunner } from '../git/GitRunner';
import { OperationQueue } from '../git/OperationQueue';
import { parseStatusSummary, STATUS_SUMMARY_ARGS } from '../git/statusSummary';
import { emptyRepoState, type RepoInfo, type RepoState, type RepoSummary, type StorePhase } from './types';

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
}

/** A short cache: opening the dropdown twice in a row does not run git twice. */
export const DEFAULT_SUMMARY_TTL_MS = 5_000;

/** Light summaries are read this many at a time. */
const SUMMARY_CONCURRENCY = 4;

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
  private readonly now: () => number;
  private readonly summaryTtlMs: number;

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
      if (context && context.info.absPath !== repo.absPath) this.dropContext(repo.id);
    }
    for (const id of [...this.states.keys()]) {
      if (ids.has(id)) continue;
      this.states.delete(id);
      this.summaryTimes.delete(id);
      this.summaryLoads.delete(id);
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
    state.summary = summary ?? state.summary;
    state.summaryError = error;
    if (changed) this.emitter.emit('statusChanged', id);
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

  /** Refreshes what is known about the selected repository: the summary and the list of remotes. */
  async refreshSelected(): Promise<void> {
    const id = this.selectedRepoId;
    if (id === null) return;
    await Promise.all([this.loadSummary(id, { force: true }), this.loadRemotes(id)]);
  }

  private async loadRemotes(id: string): Promise<void> {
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

  /** Removes every listener and subscription. */
  destroy(): void {
    for (const unsubscribe of this.queueSubscriptions.values()) unsubscribe();
    this.queueSubscriptions.clear();
    this.emitter.clear();
  }
}
