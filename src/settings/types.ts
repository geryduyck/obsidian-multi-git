import { DEFAULT_TAB, TAB_IDS, type TabId } from '../constants';
import type { RepoMode } from '../core/discovery/RepoDiscovery';
import { normaliseVaultPath } from '../core/paths';

/** Version of the stored data. Bump it when the shape changes and add a step to `migrate`. */
export const DATA_VERSION = 1;

export const MIN_SCAN_DEPTH = 1;
export const MAX_SCAN_DEPTH = 10;
export const MIN_HISTORY_PAGE_SIZE = 20;
export const MAX_HISTORY_PAGE_SIZE = 1000;

/** About ten colours that stay readable on light and dark themes. New branches take them in turn. */
export const DEFAULT_PALETTE: readonly string[] = [
  '#3b82f6',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#8b5cf6',
  '#ec4899',
  '#14b8a6',
  '#f97316',
  '#84cc16',
  '#06b6d4',
];

export interface PluginSettings {
  mode: RepoMode;
  /** Vault-relative folder of the repository in single mode. `''` is the vault root. */
  singleRepoPath: string;
  /** Vault-relative folders that are not searched. */
  excludedFolders: string[];
  maxScanDepth: number;
  /** Path of the git program. `''` means "find it automatically". */
  gitBinaryPath: string;
  remoteName: string;
  palette: string[];
  confirmDiscard: boolean;
  askStageAllOnCommit: boolean;
  historyPageSize: number;
}

/** What is remembered per repository, under its id (the vault-relative path). */
export interface RepoData {
  branchColours: Record<string, string>;
  defaultBranchOverride?: string;
}

export interface PluginData {
  version: typeof DATA_VERSION;
  settings: PluginSettings;
  lastSelectedRepoId: string | null;
  lastActiveTab: TabId;
  repos: Record<string, RepoData>;
}

export function createDefaultSettings(): PluginSettings {
  return {
    mode: 'multi',
    singleRepoPath: '',
    excludedFolders: [],
    maxScanDepth: 4,
    gitBinaryPath: '',
    remoteName: 'origin',
    palette: [...DEFAULT_PALETTE],
    confirmDiscard: true,
    askStageAllOnCommit: true,
    historyPageSize: 200,
  };
}

export function createDefaultData(): PluginData {
  return {
    version: DATA_VERSION,
    settings: createDefaultSettings(),
    lastSelectedRepoId: null,
    lastActiveTab: DEFAULT_TAB,
    repos: {},
  };
}

// -- reading unknown data ---------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function readInteger(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** A colour as it is stored: `#rgb`, `#rrggbb` or `#rrggbbaa`. Nothing else, so a stored value can never carry CSS. */
export function isValidColour(value: unknown): value is string {
  return typeof value === 'string' && /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value);
}

function readStringList(value: unknown): string[] | null {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : null;
}

/** Cleans a list of vault folders: trimmed, normalised, no empty entries, no folders outside the vault, no duplicates. */
export function cleanFolderList(folders: readonly string[]): string[] {
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const folder of folders) {
    const path = normaliseVaultPath(folder.trim());
    if (path === null || path === '' || seen.has(path)) continue;
    seen.add(path);
    clean.push(path);
  }
  return clean;
}

/** Fills the gaps of a (partial, possibly hand-edited) settings object and forces every value into its valid range. */
export function sanitiseSettings(raw: unknown): PluginSettings {
  const defaults = createDefaultSettings();
  const source = isRecord(raw) ? raw : {};

  const palette = [...new Set((readStringList(source.palette) ?? []).map((colour) => colour.trim().toLowerCase()).filter(isValidColour))];
  const remoteName = readString(source.remoteName, defaults.remoteName).trim();

  return {
    mode: source.mode === 'single' || source.mode === 'multi' ? source.mode : defaults.mode,
    singleRepoPath: normaliseVaultPath(readString(source.singleRepoPath, defaults.singleRepoPath)) ?? defaults.singleRepoPath,
    excludedFolders: cleanFolderList(readStringList(source.excludedFolders) ?? defaults.excludedFolders),
    maxScanDepth: readInteger(source.maxScanDepth, defaults.maxScanDepth, MIN_SCAN_DEPTH, MAX_SCAN_DEPTH),
    gitBinaryPath: readString(source.gitBinaryPath, defaults.gitBinaryPath).trim(),
    remoteName: remoteName === '' ? defaults.remoteName : remoteName,
    palette: palette.length > 0 ? palette : defaults.palette,
    confirmDiscard: readBoolean(source.confirmDiscard, defaults.confirmDiscard),
    askStageAllOnCommit: readBoolean(source.askStageAllOnCommit, defaults.askStageAllOnCommit),
    historyPageSize: readInteger(source.historyPageSize, defaults.historyPageSize, MIN_HISTORY_PAGE_SIZE, MAX_HISTORY_PAGE_SIZE),
  };
}

function sanitiseRepos(raw: unknown): Record<string, RepoData> {
  const repos: Record<string, RepoData> = {};
  if (!isRecord(raw)) return repos;
  for (const [id, value] of Object.entries(raw)) {
    if (!isRecord(value)) continue;
    const branchColours: Record<string, string> = {};
    if (isRecord(value.branchColours)) {
      for (const [branch, colour] of Object.entries(value.branchColours)) {
        if (isValidColour(colour)) branchColours[branch] = colour;
      }
    }
    const data: RepoData = { branchColours };
    if (typeof value.defaultBranchOverride === 'string' && value.defaultBranchOverride !== '') {
      data.defaultBranchOverride = value.defaultBranchOverride;
    }
    repos[id] = data;
  }
  return repos;
}

/**
 * Turns whatever `loadData()` returned into valid plugin data (technical plan 5). It never throws:
 *
 *   - nothing stored yet (null, undefined, not an object): all defaults;
 *   - missing or invalid fields: the default for that field;
 *   - an older version (no version, or lower than the current one): read leniently and stamped with the current version;
 *   - a newer version: the fields this version knows are kept, the rest is dropped when the data is saved again.
 *
 * Add a step here when the shape changes (version 2 and up): upgrade `source` first, then read it as below.
 */
export function migrate(raw: unknown): PluginData {
  const source = isRecord(raw) ? raw : {};
  const defaults = createDefaultData();

  const lastActiveTab = TAB_IDS.find((tab) => tab === source.lastActiveTab) ?? defaults.lastActiveTab;
  const lastSelected = source.lastSelectedRepoId;

  return {
    version: DATA_VERSION,
    settings: sanitiseSettings(source.settings),
    lastSelectedRepoId: typeof lastSelected === 'string' ? lastSelected : null,
    lastActiveTab,
    repos: sanitiseRepos(source.repos),
  };
}

/** Turns the lines of the "default branch" setting (`clients/acme: develop`, one per repository) into overrides by repository id. */
export function parseDefaultBranchLines(text: string): Record<string, string> {
  const overrides: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    // Branch names cannot contain a colon, so the last one separates the folder from the branch.
    const colon = line.lastIndexOf(':');
    if (colon < 0) continue;
    const folder = line.slice(0, colon).trim();
    const branch = line.slice(colon + 1).trim();
    if (branch === '' || /\s/.test(branch)) continue;
    const id = folder === '.' || folder === '' ? '' : normaliseVaultPath(folder);
    if (id === null) continue;
    overrides[id] = branch;
  }
  return overrides;
}

/** The reverse of `parseDefaultBranchLines`: one line per repository that has an override. The vault root is written as `.`. */
export function formatDefaultBranchLines(repos: Readonly<Record<string, RepoData>>): string {
  return Object.entries(repos)
    .filter(([, data]) => data.defaultBranchOverride !== undefined)
    .map(([id, data]) => `${id === '' ? '.' : id}: ${data.defaultBranchOverride ?? ''}`)
    .sort()
    .join('\n');
}
