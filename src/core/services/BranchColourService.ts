/** Where the colours are kept. The plugin data implements it (`repos[id].branchColours`); tests use a plain map. */
export interface BranchColourStorage {
  /** The stored colours of one repository, by branch name. */
  read(repoId: string): Readonly<Record<string, string>>;
  /** Replaces the stored colours of one repository. */
  write(repoId: string, colours: Record<string, string>): void;
}

export interface BranchColourOptions {
  storage: BranchColourStorage;
  /** The palette (a setting). Read every time, so a change in the settings applies at once. */
  getPalette: () => readonly string[];
  /** Name of the default branch of a repository, or null while it is not known. That branch always has the neutral colour. */
  getDefaultBranch: (repoId: string) => string | null;
  /** Called after a colour was stored or removed, so the screens can redraw. */
  onChange?: (repoId: string) => void;
}

/** The branches that exist in a repository, for `sync`. Names of remote branches are without the remote. */
export interface KnownBranches {
  /** Local branch names, oldest first: the oldest branch gets the first free colour. */
  local: readonly string[];
  /** Names of remote branches (`feature/x` for `origin/feature/x`). */
  remote: readonly string[];
  defaultBranch: string | null;
}

/** A small stable number for a name, to pick a colour for a branch that has no stored one. */
function hashName(name: string): number {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (Math.imul(hash, 31) + name.charCodeAt(i)) >>> 0;
  return hash;
}

/**
 * Colours of branches (functional plan 7.5, technical plan 3.5):
 *
 *   - the default branch ("main") never has a colour of its own: it shows the fixed neutral colour, which
 *     is `null` here;
 *   - a new branch gets the next unused colour of the palette (the least used one when all are taken);
 *   - a branch that has no colour yet gets one the first time it is listed (`sync`);
 *   - the user can pick another colour for any branch but main;
 *   - a remote branch uses the colour of the local branch with the same name;
 *   - colours of branches that no longer exist are removed the next time the branches are listed.
 */
export class BranchColourService {
  constructor(private readonly options: BranchColourOptions) {}

  /** The colour of a local branch, or null for the neutral colour (main, and branches without a stored colour). */
  colourOf(repoId: string, branch: string | null): string | null {
    if (branch === null || this.isDefault(repoId, branch)) return null;
    return this.options.storage.read(repoId)[branch] ?? null;
  }

  /**
   * The colour of a remote branch (`origin/feature/x`): the one of the local branch with the same name. Without
   * a local branch the colour comes from the palette, always the same one for the same name.
   */
  colourOfRemote(repoId: string, remoteRef: string): string | null {
    const slash = remoteRef.indexOf('/');
    const name = slash < 0 ? remoteRef : remoteRef.slice(slash + 1);
    if (this.isDefault(repoId, name)) return null;
    const stored = this.options.storage.read(repoId)[name];
    if (stored !== undefined) return stored;
    const palette = this.options.getPalette();
    return palette.length === 0 ? null : (palette[hashName(name) % palette.length] ?? null);
  }

  /** The colour a new branch gets: the first palette colour that no branch uses, otherwise the least used one. */
  nextColour(repoId: string): string | null {
    return this.pickUnused(this.options.storage.read(repoId));
  }

  /** Stores a colour chosen by the user. The default branch keeps its neutral colour: it is ignored. */
  setColour(repoId: string, branch: string, colour: string): void {
    if (this.isDefault(repoId, branch)) return;
    const stored = this.options.storage.read(repoId);
    if (stored[branch] === colour) return;
    this.options.storage.write(repoId, { ...stored, [branch]: colour });
    this.options.onChange?.(repoId);
  }

  /** The colour goes with the branch when it is renamed. */
  renameBranch(repoId: string, from: string, to: string): void {
    const stored = this.options.storage.read(repoId);
    const colour = stored[from];
    if (colour === undefined) return;
    const next = { ...stored };
    delete next[from];
    next[to] = colour;
    this.options.storage.write(repoId, next);
    this.options.onChange?.(repoId);
  }

  /**
   * Called whenever the branches were listed: gives every local branch without a colour its first one, and
   * forgets the colours of branches that are gone. Returns whether anything changed.
   */
  sync(repoId: string, known: KnownBranches): boolean {
    const stored = this.options.storage.read(repoId);
    const keep = new Set<string>([...known.local, ...known.remote]);
    if (known.defaultBranch !== null) keep.delete(known.defaultBranch);

    const next: Record<string, string> = {};
    for (const [branch, colour] of Object.entries(stored)) {
      if (keep.has(branch)) next[branch] = colour;
    }

    // Branches that were coloured a moment ago count as used for the next pick.
    let working = next;
    const assign = (branch: string, colour: string): void => {
      working = { ...working, [branch]: colour };
    };
    for (const branch of known.local) {
      if (branch === known.defaultBranch || working[branch] !== undefined) continue;
      const colour = this.pickUnused(working);
      if (colour !== null) assign(branch, colour);
    }

    const changed = JSON.stringify(sortKeys(working)) !== JSON.stringify(sortKeys(stored));
    if (changed) {
      this.options.storage.write(repoId, working);
      this.options.onChange?.(repoId);
    }
    return changed;
  }

  private pickUnused(colours: Readonly<Record<string, string>>): string | null {
    const palette = this.options.getPalette();
    if (palette.length === 0) return null;
    const counts = new Map<string, number>(palette.map((colour) => [colour, 0]));
    for (const colour of Object.values(colours)) {
      if (counts.has(colour)) counts.set(colour, (counts.get(colour) ?? 0) + 1);
    }
    let best = palette[0] ?? null;
    let bestCount = Number.POSITIVE_INFINITY;
    for (const colour of palette) {
      const count = counts.get(colour) ?? 0;
      if (count < bestCount) {
        best = colour;
        bestCount = count;
      }
    }
    return best;
  }

  private isDefault(repoId: string, branch: string): boolean {
    return this.options.getDefaultBranch(repoId) === branch;
  }
}

function sortKeys(record: Readonly<Record<string, string>>): [string, string][] {
  return Object.entries(record).sort(([a], [b]) => a.localeCompare(b));
}
