import type { TabId } from '../constants';
import { type EventArgs, TypedEmitter, type Unsubscribe } from '../shared/emitter';
import { Debouncer, type Scheduler, windowScheduler } from '../shared/scheduler';
import { migrate, type PluginData, type PluginSettings, sanitiseSettings } from './types';

/** How long saves wait for further changes (technical plan 5). */
export const SAVE_DELAY_MS = 300;

/** Where the data lives: the plugin's `loadData` and `saveData`. */
export interface Persistence {
  load(): Promise<unknown>;
  save(data: PluginData): Promise<void>;
}

export type SettingKey = keyof PluginSettings;

export interface DataStoreEvents {
  /** One or more settings changed value. Carries the names of the settings that did. */
  settingsChanged: readonly SettingKey[];
}

/**
 * The one owner of the persisted data (technical plan 5). Reads go through `data` and `settings`,
 * writes through the methods below, and every change is saved after a short pause so that typing in a
 * settings field does not write the file on every key.
 */
export class DataStore {
  private current: PluginData = migrate(null);
  private readonly emitter = new TypedEmitter<DataStoreEvents>();
  private readonly saver: Debouncer;
  private saving: Promise<void> = Promise.resolve();
  private loaded = false;
  private readonly onSaveError: ((error: unknown) => void) | undefined;

  constructor(
    private readonly persistence: Persistence,
    options: {
      scheduler?: Scheduler;
      delayMs?: number;
      /** Called when a save fails. The data stays in memory and the next change tries again. */
      onSaveError?: (error: unknown) => void;
    } = {},
  ) {
    const { scheduler = windowScheduler, delayMs = SAVE_DELAY_MS } = options;
    this.onSaveError = options.onSaveError;
    this.saver = new Debouncer(() => {
      void this.writeNow();
    }, delayMs, scheduler);
  }

  /** Reads and migrates the stored data. Call once, before anything else. */
  async load(): Promise<void> {
    this.current = migrate(await this.persistence.load());
    this.loaded = true;
  }

  get data(): Readonly<PluginData> {
    return this.current;
  }

  get settings(): Readonly<PluginSettings> {
    return this.current.settings;
  }

  on<K extends keyof DataStoreEvents>(name: K, listener: (...args: EventArgs<DataStoreEvents[K]>) => void): Unsubscribe {
    return this.emitter.on(name, listener);
  }

  /** Changes settings. Invalid values are corrected, unchanged values are ignored. */
  updateSettings(patch: Partial<PluginSettings>): void {
    const before = this.current.settings;
    const after = sanitiseSettings({ ...before, ...patch });
    const changed = (Object.keys(after) as SettingKey[]).filter((key) => JSON.stringify(after[key]) !== JSON.stringify(before[key]));
    if (changed.length === 0) return;
    this.current = { ...this.current, settings: after };
    this.queueSave();
    this.emitter.emit('settingsChanged', changed);
  }

  setLastSelectedRepoId(id: string | null): void {
    if (this.current.lastSelectedRepoId === id) return;
    this.current = { ...this.current, lastSelectedRepoId: id };
    this.queueSave();
  }

  setLastActiveTab(tab: TabId): void {
    if (this.current.lastActiveTab === tab) return;
    this.current = { ...this.current, lastActiveTab: tab };
    this.queueSave();
  }

  /** Writes any pending change now and waits for the write to finish. Call on unload. */
  async flush(): Promise<void> {
    this.saver.flush();
    await this.saving;
  }

  private queueSave(): void {
    if (this.loaded) this.saver.trigger();
  }

  /** Saves one write at a time, so a slow write is never overtaken by a newer one. Never rejects. */
  private writeNow(): Promise<void> {
    this.saving = this.saving.then(async () => {
      try {
        await this.persistence.save(this.current);
      } catch (error) {
        this.onSaveError?.(error);
      }
    });
    return this.saving;
  }
}
