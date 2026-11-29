/**
 * Test-only stand-in for the `obsidian` package (aliased in vitest.config.ts).
 *
 * It models the behaviour the plugin relies on (registering views and commands, the leaf
 * lifecycle, events, a few vault classes) but is not a faithful Obsidian runtime. Keep it small:
 * add a symbol only when a test needs it, and document what it simulates.
 *
 * DOM: in the default node environment elements are `StubElement`s. In a test file that opts in
 * with `// @vitest-environment jsdom`, elements are real jsdom elements patched with Obsidian's
 * helpers (`createDiv`, `empty`, `addClass`, ...) by `installObsidianDomHelpers()`.
 */

type Listener = (...args: unknown[]) => unknown;

// ---------------------------------------------------------------------------------------------
// Elements
// ---------------------------------------------------------------------------------------------

/** The subset of Obsidian's `DomElementInfo` that the stub understands. */
export interface StubElementInfo {
  cls?: string | string[];
  text?: string;
  title?: string;
  attr?: Record<string, string | number | boolean | null>;
}

function classList(cls: string | string[] | undefined): string[] {
  if (cls === undefined) return [];
  return (Array.isArray(cls) ? cls : cls.split(/\s+/)).filter(Boolean);
}

/** A tiny element for tests that do not need a real DOM. Implements the Obsidian helpers the views use. */
export class StubElement {
  readonly children: StubElement[] = [];
  readonly classes = new Set<string>();
  readonly attributes = new Map<string, string>();
  /** CSS custom properties set through `setCssProps`. */
  readonly cssProps = new Map<string, string>();
  /** Listeners added with `addEventListener`, by event type. `dispatch()` calls them. */
  readonly listeners = new Map<string, Listener[]>();
  parent: StubElement | null = null;
  text = '';

  constructor(readonly tagName = 'div') {}

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  /** Calls the listeners of an event, like the browser would for a click or a key press. */
  dispatch(type: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(type) ?? []) listener(...args);
  }

  createEl(tag: string, info: StubElementInfo = {}): StubElement {
    const child = new StubElement(tag);
    child.parent = this;
    for (const name of classList(info.cls)) child.classes.add(name);
    if (info.text !== undefined) child.text = info.text;
    if (info.title !== undefined) child.attributes.set('title', info.title);
    for (const [key, value] of Object.entries(info.attr ?? {})) {
      if (value !== null) child.attributes.set(key, String(value));
    }
    this.children.push(child);
    return child;
  }

  createDiv(info: StubElementInfo = {}): StubElement {
    return this.createEl('div', info);
  }

  createSpan(info: StubElementInfo = {}): StubElement {
    return this.createEl('span', info);
  }

  empty(): void {
    this.children.length = 0;
    this.text = '';
  }

  addClass(...names: string[]): void {
    for (const name of names) this.classes.add(name);
  }

  removeClass(...names: string[]): void {
    for (const name of names) this.classes.delete(name);
  }

  toggleClass(name: string, force: boolean): void {
    if (force) this.classes.add(name);
    else this.classes.delete(name);
  }

  hasClass(name: string): boolean {
    return this.classes.has(name);
  }

  setText(text: string): void {
    this.text = text;
  }

  setAttr(name: string, value: string | number | boolean | null): void {
    if (value === null) this.attributes.delete(name);
    else this.attributes.set(name, String(value));
  }

  setCssProps(props: Record<string, string>): void {
    for (const [name, value] of Object.entries(props)) {
      if (value === '') this.cssProps.delete(name);
      else this.cssProps.set(name, value);
    }
  }

  /** All text of this element and its descendants, in document order. */
  getText(): string {
    return [this.text, ...this.children.map((child) => child.getText())].filter(Boolean).join(' ');
  }

  /** First descendant (depth first) that carries the class, or null. */
  find(className: string): StubElement | null {
    for (const child of this.children) {
      if (child.classes.has(className)) return child;
      const nested = child.find(className);
      if (nested) return nested;
    }
    return null;
  }
}

/** The subset of Obsidian's `SvgElementInfo` that the stub understands. */
export interface StubSvgInfo {
  cls?: string | string[];
  attr?: Record<string, string | number | boolean | null>;
}

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

type ElementHelpers = {
  createSvg(this: Element, tag: string, info?: StubSvgInfo | string, callback?: (el: SVGElement) => void): SVGElement;
  createEl(this: HTMLElement, tag: string, info?: StubElementInfo): HTMLElement;
  createDiv(this: HTMLElement, info?: StubElementInfo): HTMLElement;
  createSpan(this: HTMLElement, info?: StubElementInfo): HTMLElement;
  empty(this: HTMLElement): void;
  addClass(this: HTMLElement, ...names: string[]): void;
  removeClass(this: HTMLElement, ...names: string[]): void;
  toggleClass(this: HTMLElement, name: string, force: boolean): void;
  hasClass(this: HTMLElement, name: string): boolean;
  setText(this: HTMLElement, text: string): void;
  setAttr(this: HTMLElement, name: string, value: string | number | boolean | null): void;
  setCssProps(this: HTMLElement, props: Record<string, string>): void;
};

const domHelpers: ElementHelpers = {
  createSvg(tag, info = {}, callback) {
    const options = typeof info === 'string' ? { cls: info } : info;
    const el = this.ownerDocument.createElementNS(SVG_NAMESPACE, tag);
    // Like Obsidian: a string is ONE class token, so a space throws (several classes must be an array).
    const cls = options.cls;
    if (typeof cls === 'string') {
      if (cls !== '') el.classList.add(cls);
    } else if (cls) {
      el.classList.add(...cls);
    }
    for (const [key, value] of Object.entries(options.attr ?? {})) {
      if (value !== null) el.setAttribute(key, String(value));
    }
    callback?.(el);
    this.appendChild(el);
    return el;
  },
  createEl(tag, info = {}) {
    const el = this.ownerDocument.createElement(tag);
    el.classList.add(...classList(info.cls));
    if (info.text !== undefined) el.textContent = info.text;
    if (info.title !== undefined) el.title = info.title;
    for (const [key, value] of Object.entries(info.attr ?? {})) {
      if (value !== null) el.setAttribute(key, String(value));
    }
    this.appendChild(el);
    return el;
  },
  createDiv(info) {
    return domHelpers.createEl.call(this, 'div', info);
  },
  createSpan(info) {
    return domHelpers.createEl.call(this, 'span', info);
  },
  empty() {
    while (this.firstChild) this.removeChild(this.firstChild);
  },
  addClass(...names) {
    this.classList.add(...names);
  },
  removeClass(...names) {
    this.classList.remove(...names);
  },
  toggleClass(name, force) {
    this.classList.toggle(name, force);
  },
  hasClass(name) {
    return this.classList.contains(name);
  },
  setText(text) {
    this.textContent = text;
  },
  setAttr(name, value) {
    if (value === null) this.removeAttribute(name);
    else this.setAttribute(name, String(value));
  },
  setCssProps(props) {
    for (const [name, value] of Object.entries(props)) this.style.setProperty(name, value);
  },
};

/**
 * Patches jsdom's `HTMLElement` and `SVGElement` with Obsidian's element helpers (Obsidian has them on every node: an SVG element
 * can create children and take classes and CSS properties too). Idempotent; needs a DOM environment.
 */
export function installObsidianDomHelpers(): void {
  if (typeof HTMLElement === 'undefined') {
    throw new Error('installObsidianDomHelpers needs a DOM: add `// @vitest-environment jsdom` to the test file.');
  }
  const descriptors = Object.fromEntries(Object.entries(domHelpers).map(([name, value]) => [name, { value, configurable: true, writable: true }]));
  Object.defineProperties(HTMLElement.prototype, descriptors);
  Object.defineProperties(SVGElement.prototype, descriptors);
}

/** Creates the root element of a view or setting tab: a jsdom element when there is a DOM, otherwise a StubElement. */
export function createStubElement(): HTMLElement {
  if (typeof document !== 'undefined') {
    installObsidianDomHelpers();
    return document.createElement('div');
  }
  return new StubElement() as unknown as HTMLElement;
}

// ---------------------------------------------------------------------------------------------
// Events and components
// ---------------------------------------------------------------------------------------------

export interface EventRef {
  readonly events: Events;
  readonly name: string;
  readonly callback: Listener;
}

export class Events {
  private readonly listeners = new Map<string, Set<Listener>>();

  on(name: string, callback: Listener): EventRef {
    const set = this.listeners.get(name) ?? new Set<Listener>();
    set.add(callback);
    this.listeners.set(name, set);
    return { events: this, name, callback };
  }

  off(name: string, callback: Listener): void {
    this.listeners.get(name)?.delete(callback);
  }

  offref(ref: EventRef): void {
    this.off(ref.name, ref.callback);
  }

  trigger(name: string, ...args: unknown[]): void {
    for (const callback of [...(this.listeners.get(name) ?? [])]) callback(...args);
  }
}

/** Mirrors Obsidian's lifecycle: `load()` runs `onload`, `unload()` runs registered cleanups, children, then `onunload`. */
export class Component {
  private loaded = false;
  private readonly children: Component[] = [];
  private readonly cleanups: (() => void)[] = [];
  /** What the last `onload()` returned, as a promise, so a test can wait for an async `onload`. Stub detail. */
  loadResult: Promise<void> = Promise.resolve();

  load(): void {
    if (this.loaded) return;
    this.loaded = true;
    this.loadResult = Promise.resolve(this.onload());
    for (const child of this.children) child.load();
  }

  unload(): void {
    if (!this.loaded) return;
    this.loaded = false;
    for (const child of this.children.splice(0).reverse()) child.unload();
    for (const cleanup of this.cleanups.splice(0).reverse()) cleanup();
    this.onunload();
  }

  onload(): void | Promise<void> {}

  onunload(): void {}

  addChild<T extends Component>(child: T): T {
    this.children.push(child);
    if (this.loaded) child.load();
    return child;
  }

  removeChild<T extends Component>(child: T): T {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    child.unload();
    return child;
  }

  register(cleanup: () => void): void {
    this.cleanups.push(cleanup);
  }

  registerEvent(ref: EventRef): void {
    this.register(() => ref.events.offref(ref));
  }

  registerInterval(id: number): number {
    this.register(() => {
      clearInterval(id);
    });
    return id;
  }

  registerDomEvent(target: EventTarget, type: string, callback: EventListener): void {
    target.addEventListener(type, callback);
    this.register(() => {
      target.removeEventListener(type, callback);
    });
  }
}

// ---------------------------------------------------------------------------------------------
// Views and workspace
// ---------------------------------------------------------------------------------------------

export interface ViewState {
  type: string;
  state?: Record<string, unknown>;
  active?: boolean;
}

export abstract class View extends Component {
  readonly app: App;
  readonly containerEl: HTMLElement = createStubElement();

  constructor(readonly leaf: WorkspaceLeaf) {
    super();
    this.app = leaf.app;
  }

  abstract getViewType(): string;

  abstract getDisplayText(): string;

  getIcon(): string {
    return 'document';
  }

  onOpen(): Promise<void> {
    return Promise.resolve();
  }

  onClose(): Promise<void> {
    return Promise.resolve();
  }

  getState(): Record<string, unknown> {
    return {};
  }

  setState(_state: unknown, _result: { history: boolean }): Promise<void> {
    return Promise.resolve();
  }
}

export abstract class ItemView extends View {
  readonly contentEl: HTMLElement = this.containerEl.createDiv({ cls: 'view-content' });

  addAction(_icon: string, _title: string, _callback: (evt: MouseEvent) => unknown): HTMLElement {
    return createStubElement();
  }
}

export type ViewCreator = (leaf: WorkspaceLeaf) => View;

export class WorkspaceLeaf extends Component {
  view: View | null = null;

  constructor(
    readonly app: App,
    /** Where the leaf lives. Stub detail: Obsidian does not expose this. */
    readonly side: 'left' | 'right' | 'root' = 'root',
  ) {
    super();
  }

  async setViewState(state: ViewState): Promise<void> {
    await this.view?.onClose();
    const creator = this.app.viewRegistry.viewByType.get(state.type);
    if (!creator) throw new Error(`No view registered for type "${state.type}"`);
    this.view = creator(this);
    await this.view.onOpen();
    if (state.state) await this.view.setState(state.state, { history: false });
  }

  getViewState(): ViewState {
    return { type: this.view?.getViewType() ?? 'empty' };
  }

  detach(): void {
    this.app.workspace.removeLeaf(this);
  }
}

export class Workspace extends Events {
  /** All leaves that exist, in creation order. */
  readonly leaves: WorkspaceLeaf[] = [];
  /** Every leaf passed to `revealLeaf`, in call order. Stub detail for assertions. */
  readonly revealed: WorkspaceLeaf[] = [];

  constructor(readonly app: App) {
    super();
  }

  getLeavesOfType(type: string): WorkspaceLeaf[] {
    return this.leaves.filter((leaf) => leaf.view?.getViewType() === type);
  }

  /** Calls `callback` for every leaf, like Obsidian does. */
  iterateAllLeaves(callback: (leaf: WorkspaceLeaf) => unknown): void {
    for (const leaf of [...this.leaves]) callback(leaf);
  }

  /** A new leaf in the main area (the stub has no split layout). */
  getLeaf(_newLeaf?: boolean | 'tab' | 'split' | 'window'): WorkspaceLeaf {
    const leaf = new WorkspaceLeaf(this.app, 'root');
    this.leaves.push(leaf);
    return leaf;
  }

  /** The note that is open. Stub detail: tests set it directly. */
  activeFile: TFile | null = null;

  getActiveFile(): TFile | null {
    return this.activeFile;
  }

  getRightLeaf(_split: boolean): WorkspaceLeaf | null {
    const leaf = new WorkspaceLeaf(this.app, 'right');
    this.leaves.push(leaf);
    return leaf;
  }

  revealLeaf(leaf: WorkspaceLeaf): Promise<void> {
    this.revealed.push(leaf);
    return Promise.resolve();
  }

  removeLeaf(leaf: WorkspaceLeaf): void {
    const index = this.leaves.indexOf(leaf);
    if (index >= 0) this.leaves.splice(index, 1);
    leaf.view = null;
  }

  /** Obsidian calls back once the layout is ready; the stub is always ready. */
  onLayoutReady(callback: () => void): void {
    callback();
  }
}

// ---------------------------------------------------------------------------------------------
// Vault and files
// ---------------------------------------------------------------------------------------------

export class FileSystemAdapter {
  constructor(private readonly basePath: string) {}

  getBasePath(): string {
    return this.basePath;
  }
}

export class Vault extends Events {
  /** Obsidian's configuration folder. Stub detail: it is the default name. */
  readonly configDir: string = ['.', 'obsidian'].join('');

  constructor(
    readonly adapter: FileSystemAdapter,
    private readonly name = 'stub-vault',
  ) {
    super();
  }

  getName(): string {
    return this.name;
  }
}

export class TAbstractFile {
  constructor(
    public path: string,
    public name = path.split('/').pop() ?? path,
  ) {}
}

export class TFile extends TAbstractFile {}

/** A note editor. Stub detail: `save()` only counts how often it was called. */
export class MarkdownView extends ItemView {
  file: TFile | null = null;
  saveCalls = 0;

  getViewType(): string {
    return 'markdown';
  }

  getDisplayText(): string {
    return this.file?.name ?? '';
  }

  save(): Promise<void> {
    this.saveCalls += 1;
    return Promise.resolve();
  }
}

export class TFolder extends TAbstractFile {
  children: TAbstractFile[] = [];
}

/** Obsidian's `normalizePath`, close enough for tests: forward slashes, collapsed, no leading or trailing slash. */
export function normalizePath(path: string): string {
  const normalised = path.replace(/[\\/]+/g, '/').replace(/^\/+|\/+$/g, '');
  return normalised === '' ? '/' : normalised;
}

// ---------------------------------------------------------------------------------------------
// App and plugin
// ---------------------------------------------------------------------------------------------

export interface Command {
  id: string;
  name: string;
  icon?: string;
  callback?: () => unknown;
  checkCallback?: (checking: boolean) => boolean | void;
}

class CommandRegistry {
  readonly commands = new Map<string, Command>();

  addCommand(command: Command): void {
    this.commands.set(command.id, command);
  }

  removeCommand(id: string): void {
    this.commands.delete(id);
  }

  /** Runs a command like the command palette would. Returns false when the command does not exist. */
  executeCommandById(id: string): boolean {
    const command = this.commands.get(id);
    if (!command) return false;
    if (command.checkCallback) {
      if (command.checkCallback(true) === false) return false;
      command.checkCallback(false);
    } else {
      void command.callback?.();
    }
    return true;
  }
}

class ViewRegistry {
  readonly viewByType = new Map<string, ViewCreator>();
}

export class App {
  readonly workspace: Workspace;
  readonly commands = new CommandRegistry();
  readonly viewRegistry = new ViewRegistry();
  readonly vault: Vault;

  constructor(basePath = '/stub-vault') {
    this.workspace = new Workspace(this);
    this.vault = new Vault(new FileSystemAdapter(basePath));
  }
}

/** Creates an app whose vault lives at `basePath` (default `/stub-vault`; nothing is read from or written to it). */
export function createStubApp(basePath?: string): App {
  return new App(basePath);
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  minAppVersion: string;
  description: string;
  author?: string;
  isDesktopOnly?: boolean;
}

export interface RibbonIconRecord {
  icon: string;
  title: string;
  callback: (evt: MouseEvent) => unknown;
  el: HTMLElement;
}

export abstract class Plugin extends Component {
  /** What the plugin registered, for assertions. Stub detail: Obsidian keeps these internally. */
  readonly registered = {
    ribbonIcons: [] as RibbonIconRecord[],
    settingTabs: [] as PluginSettingTab[],
    statusBarItems: [] as HTMLElement[],
  };

  private data: string | null = null;

  constructor(
    readonly app: App,
    readonly manifest: PluginManifest,
  ) {
    super();
  }

  /** Registers a command under `<plugin id>:<command id>`, like Obsidian does. */
  addCommand(command: Command): Command {
    const full = { ...command, id: `${this.manifest.id}:${command.id}` };
    this.app.commands.addCommand(full);
    this.register(() => {
      this.app.commands.removeCommand(full.id);
    });
    return full;
  }

  addRibbonIcon(icon: string, title: string, callback: (evt: MouseEvent) => unknown): HTMLElement {
    const el = createStubElement();
    this.registered.ribbonIcons.push({ icon, title, callback, el });
    return el;
  }

  addSettingTab(tab: PluginSettingTab): void {
    this.registered.settingTabs.push(tab);
  }

  addStatusBarItem(): HTMLElement {
    const el = createStubElement();
    this.registered.statusBarItems.push(el);
    return el;
  }

  registerView(type: string, creator: ViewCreator): void {
    this.app.viewRegistry.viewByType.set(type, creator);
    this.register(() => {
      this.app.viewRegistry.viewByType.delete(type);
    });
  }

  /** Persisted data lives in memory, as JSON, so tests see what a real save and load would give back. */
  loadData(): Promise<unknown> {
    return Promise.resolve(this.data === null ? null : (JSON.parse(this.data) as unknown));
  }

  saveData(data: unknown): Promise<void> {
    this.data = JSON.stringify(data);
    return Promise.resolve();
  }
}

export abstract class PluginSettingTab {
  readonly containerEl: HTMLElement = createStubElement();

  constructor(
    readonly app: App,
    readonly plugin: Plugin,
  ) {}

  getSettingDefinitions(): unknown[] {
    return [];
  }

  getControlValue(_key: string): unknown {
    return undefined;
  }

  setControlValue(_key: string, _value: unknown): void | Promise<void> {}

  /** Re-evaluates `visible` and `disabled` predicates. Counted so tests can see it ran. Stub detail. */
  refreshes = 0;

  refreshDomState(): void {
    this.refreshes += 1;
  }

  display(): void {}

  hide(): void {}
}

// ---------------------------------------------------------------------------------------------
// Small UI classes
// ---------------------------------------------------------------------------------------------

/** Records every message so tests can assert what the user was told. Call `Notice.reset()` between tests. */
export class Notice {
  static readonly shown: string[] = [];
  /** Every notice that was created, so a test can reach the buttons of one. Cleared by `Notice.reset()`. */
  static readonly created: Notice[] = [];

  /** The element of the message. Code that adds buttons to a notice appends them here, like with the real one. */
  readonly messageEl: HTMLElement = createStubElement();
  hidden = false;

  constructor(message: string | DocumentFragment, _timeout?: number) {
    Notice.shown.push(typeof message === 'string' ? message : (message.textContent ?? ''));
    Notice.created.push(this);
  }

  static reset(): void {
    Notice.shown.length = 0;
    Notice.created.length = 0;
  }

  hide(): void {
    this.hidden = true;
  }

  setMessage(message: string | DocumentFragment): this {
    Notice.shown.push(typeof message === 'string' ? message : (message.textContent ?? ''));
    return this;
  }
}

/** Records the keys a modal or view registered. `press()` is the test's way of pressing one. Stub detail. */
export class Scope {
  readonly handlers: { modifiers: string[]; key: string | null; callback: (event: KeyboardEvent) => unknown }[] = [];

  constructor(readonly parent?: Scope) {}

  register(modifiers: string[], key: string | null, callback: (event: KeyboardEvent) => unknown): { modifiers: string[]; key: string | null } {
    this.handlers.push({ modifiers, key, callback });
    return { modifiers, key };
  }

  /** Runs the handler registered for the key. Returns what it returned, or `true` ("not handled") when there is none. */
  press(key: string, event: KeyboardEvent = new KeyboardEvent('keydown', { key })): unknown {
    const handler = this.handlers.find((entry) => entry.key === key);
    return handler ? handler.callback(event) : true;
  }
}

/**
 * Open/close lifecycle only; build the content in `onOpen` like the real one. Obsidian closes a modal
 * on Escape by itself: the stub does the same through `scope`.
 */
export class Modal {
  /** Every modal that was opened, so a test can reach one that the code under test created itself. Call `Modal.reset()` between tests. */
  static readonly opened: Modal[] = [];

  static reset(): void {
    Modal.opened.length = 0;
  }

  readonly containerEl: HTMLElement = createStubElement();
  readonly modalEl: HTMLElement = createStubElement();
  readonly titleEl: HTMLElement = createStubElement();
  readonly contentEl: HTMLElement = createStubElement();
  readonly scope = new Scope();
  isOpen = false;

  constructor(readonly app: App) {
    this.scope.register([], 'Escape', () => {
      this.close();
      return false;
    });
  }

  setTitle(title: string): this {
    this.titleEl.setText(title);
    return this;
  }

  open(): void {
    this.isOpen = true;
    Modal.opened.push(this);
    this.onOpen();
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.onClose();
  }

  onOpen(): void {}

  onClose(): void {}
}

/** A search box over a list of items. Stub detail: tests call `choose()` to pick an item, like a click would. */
export abstract class FuzzySuggestModal<T> extends Modal {
  placeholder = '';

  setPlaceholder(placeholder: string): this {
    this.placeholder = placeholder;
    return this;
  }

  abstract getItems(): T[];
  abstract getItemText(item: T): string;
  abstract onChooseItem(item: T, evt: MouseEvent | KeyboardEvent): void;

  /** The texts of the items, as the list would show them. */
  suggestions(): string[] {
    return this.getItems().map((item) => this.getItemText(item));
  }

  /** Picks the item whose text is `text` and closes the dialog. */
  choose(text: string): void {
    const item = this.getItems().find((candidate) => this.getItemText(candidate) === text);
    if (!item) throw new Error(`No item "${text}"`);
    this.close();
    this.onChooseItem(item, new MouseEvent('click'));
  }
}

/** A text field of a `Setting`. `type()` is the test's way of typing into it. Stub detail. */
export class TextComponent {
  value = '';
  placeholder = '';
  private changeCallback: ((value: string) => unknown) | null = null;

  setPlaceholder(placeholder: string): this {
    this.placeholder = placeholder;
    return this;
  }

  setValue(value: string): this {
    this.value = value;
    return this;
  }

  getValue(): string {
    return this.value;
  }

  onChange(callback: (value: string) => unknown): this {
    this.changeCallback = callback;
    return this;
  }

  type(value: string): void {
    this.value = value;
    void this.changeCallback?.(value);
  }
}

/** A button of a `Setting`. `click()` is the test's way of pressing it. Stub detail. */
export class ButtonComponent {
  text = '';
  disabled = false;
  private clickCallback: (() => unknown) | null = null;

  setButtonText(text: string): this {
    this.text = text;
    return this;
  }

  setDisabled(disabled: boolean): this {
    this.disabled = disabled;
    return this;
  }

  onClick(callback: () => unknown): this {
    this.clickCallback = callback;
    return this;
  }

  click(): void {
    void this.clickCallback?.();
  }
}

/** A settings row that records the components added to it instead of drawing them. */
export class Setting {
  readonly settingEl: HTMLElement = createStubElement();
  readonly descEl: HTMLElement = createStubElement();
  readonly controlEl: HTMLElement = createStubElement();
  readonly texts: TextComponent[] = [];
  readonly buttons: ButtonComponent[] = [];
  name = '';
  desc = '';

  constructor(readonly containerEl: HTMLElement = createStubElement()) {}

  setName(name: string): this {
    this.name = name;
    return this;
  }

  setDesc(desc: string): this {
    this.desc = desc;
    return this;
  }

  addText(callback: (component: TextComponent) => unknown): this {
    const component = new TextComponent();
    callback(component);
    this.texts.push(component);
    return this;
  }

  addButton(callback: (component: ButtonComponent) => unknown): this {
    const component = new ButtonComponent();
    callback(component);
    this.buttons.push(component);
    return this;
  }
}

/** One entry of a `Menu`, as the plugin built it. Stub detail: tests read these records. */
export class MenuItem {
  title = '';
  icon = '';
  disabled = false;
  warning = false;
  section = '';
  callback: (() => unknown) | null = null;
  /** The element of the entry. Real Obsidian has one at run time but does not document it. Stub detail. */
  readonly dom: HTMLElement = createStubElement();

  setTitle(title: string): this {
    this.title = title;
    return this;
  }

  setIcon(icon: string | null): this {
    this.icon = icon ?? '';
    return this;
  }

  setDisabled(disabled: boolean): this {
    this.disabled = disabled;
    return this;
  }

  setWarning(warning: boolean): this {
    this.warning = warning;
    return this;
  }

  setSection(section: string): this {
    this.section = section;
    return this;
  }

  onClick(callback: () => unknown): this {
    this.callback = callback;
    return this;
  }
}

/** Records the items instead of showing a native menu. Every menu that was shown is kept in `Menu.shown`. */
export class Menu {
  static readonly shown: Menu[] = [];
  readonly items: MenuItem[] = [];
  position: { x: number; y: number } | null = null;

  static reset(): void {
    Menu.shown.length = 0;
  }

  addItem(callback: (item: MenuItem) => unknown): this {
    const item = new MenuItem();
    callback(item);
    this.items.push(item);
    return this;
  }

  addSeparator(): this {
    return this;
  }

  showAtPosition(position: { x: number; y: number }): this {
    this.position = position;
    Menu.shown.push(this);
    return this;
  }
}

/** Records the icon that was set, instead of drawing it. */
export function setIcon(parent: HTMLElement | StubElement, iconId: string): void {
  if (parent instanceof StubElement) parent.attributes.set('data-icon', iconId);
  else parent.setAttribute('data-icon', iconId);
}

export const Platform = {
  isDesktop: true,
  isDesktopApp: true,
  isMobile: false,
  isMobileApp: false,
  isMacOS: process.platform === 'darwin',
  isWin: process.platform === 'win32',
  isLinux: process.platform === 'linux',
} as const;
