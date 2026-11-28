import type { Plugin, TFile } from 'obsidian';

import { repoForVaultPath, toRepoPath } from '../../core/paths';
import type { RepoStore } from '../../core/repo/RepoStore';
import type { ConflictService } from '../../core/services/ConflictService';
import { STRINGS } from '../strings';
import type { NoticeAction } from './SyncActions';

/** The same note is only announced once in this time: opening it again and again does not stack notices. */
const REPEAT_AFTER_MS = 30_000;

export interface ConflictNoticeDeps {
  store: Pick<RepoStore, 'repos' | 'getMergeState'>;
  conflicts: Pick<ConflictService, 'isConflicted'>;
  /** Shows a notice with a button. */
  notifyWithActions: (message: string, actions: NoticeAction[]) => void;
  /** Opens the resolver for a file (`repoPath` is relative to the repository). */
  open: (repoId: string, repoPath: string) => void;
  /** Milliseconds since 1970. Replaceable for tests. */
  now?: () => number;
}

/**
 * When the user opens a note that is in conflict in the normal editor (functional plan 10.2), a notice says so and offers
 * "Resolve with Multi Git", which opens the resolver. Returns the function that handles one opened file.
 */
export function createConflictNotice(deps: ConflictNoticeDeps): (file: Pick<TFile, 'path' | 'name'> | null) => Promise<void> {
  const now = deps.now ?? ((): number => Date.now());
  const shown = new Map<string, number>();

  return async (file) => {
    if (!file) return;
    const repo = repoForVaultPath(deps.store.repos, file.path);
    const repoPath = repo ? toRepoPath(repo, file.path) : null;
    if (!repo || repoPath === null) return;

    const key = `${repo.id}\0${repoPath}`;
    const last = shown.get(key);
    if (last !== undefined && now() - last < REPEAT_AFTER_MS) return;
    // Something that was started outside Multi Git cannot be settled here: the resolver would only say so.
    if (deps.store.getMergeState(repo.id)?.context === 'otherOperation') return;
    const conflicted = await deps.conflicts.isConflicted(repo.id, repoPath).catch(() => false);
    if (!conflicted) return;

    shown.set(key, now());
    const text = STRINGS.conflicts.notices;
    deps.notifyWithActions(text.openNote(file.name), [
      {
        label: text.openNoteAction,
        onClick: () => {
          deps.open(repo.id, repoPath);
        },
      },
    ]);
  };
}

/** Listens for opened notes (Obsidian's `file-open` event) until the plugin unloads. */
export function registerConflictNotice(plugin: Plugin, deps: ConflictNoticeDeps): void {
  const handle = createConflictNotice(deps);
  plugin.registerEvent(
    plugin.app.workspace.on('file-open', (file) => {
      void handle(file);
    }),
  );
}
