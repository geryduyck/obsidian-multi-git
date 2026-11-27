import { decodeUtf8 } from '../../core/conflicts/bytes';
import { normaliseLineBreaks } from '../../core/conflicts/parseConflicts';
import type { ConflictFileData, ConflictSide, ConflictVersions } from '../../core/services/ConflictService';
import type { MergeLabels } from '../conflicts/mergeLabels';
import { STRINGS } from '../strings';

const text = STRINGS.conflicts.resolver;

export interface ResolverWholeOptions {
  /** A file that is settled as a whole: its reason, or the one-sided case. */
  data: Exclude<ConflictFileData, { mode: 'sections' }>;
  labels: MergeLabels;
  versions: ConflictVersions;
  /** Settles the file with one side. For a file one side deleted, the side that has the file keeps it. */
  onChoose: (side: ConflictSide) => void;
}

/** Image types the preview can show (Obsidian shows these too), by file extension. */
const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
};

/** The image type of a file name, or null when it is not an image the preview can show. */
export function imageTypeOf(path: string): string | null {
  const dot = path.lastIndexOf('.');
  return dot < 0 ? null : (IMAGE_TYPES[path.slice(dot + 1).toLowerCase()] ?? null);
}

/**
 * The body of the resolver for a file that is settled as a whole (functional plan 10.3): a binary file, a file whose
 * sections cannot be read, or a file that one side deleted. It shows both versions where it can (images as pictures, text as
 * text) and the buttons that choose one.
 */
export class ResolverWhole {
  readonly el: HTMLElement;
  private readonly urls: string[] = [];
  private readonly buttons: HTMLButtonElement[] = [];

  constructor(
    parent: HTMLElement,
    private readonly options: ResolverWholeOptions,
  ) {
    this.el = parent.createDiv({ cls: 'mgit-resolver__whole' });
    if (options.data.mode === 'oneSided') this.drawOneSided(options.data);
    else this.drawWhole(options.data.reason);
  }

  /** Switches the buttons off while the choice is being saved. */
  setBusy(busy: boolean): void {
    for (const button of this.buttons) {
      button.setAttr('aria-disabled', busy ? 'true' : null);
      button.toggleClass('mgit-button--disabled', busy);
    }
  }

  destroy(): void {
    for (const url of this.urls.splice(0)) URL.revokeObjectURL(url);
    this.el.remove();
  }

  // -- the two modes ---------------------------------------------------------------------------

  private drawWhole(reason: 'binary' | 'unparseable' | 'noMarkers'): void {
    const { labels, versions, data } = this.options;
    this.el.createEl('p', { cls: 'mgit-resolver__explain', text: text.whole[reason] });
    const columns = this.el.createDiv({ cls: 'mgit-whole__columns' });
    const side = (kind: ConflictSide, heading: string, caption: string, hint: string, label: string, bytes: Uint8Array | null): void => {
      const column = columns.createDiv({ cls: `mgit-whole__side mgit-whole__side--${kind}`, attr: { title: hint } });
      const title = column.createDiv({ cls: 'mgit-conflict-card__heading' });
      title.createSpan({ cls: 'mgit-conflict-card__name', text: heading });
      title.createSpan({ cls: 'mgit-conflict-card__caption', text: caption });
      this.drawPreview(column, bytes, data.info.path, reason === 'binary');
      this.button(column, label, hint, () => {
        this.options.onChoose(kind);
      });
    };
    side('mine', text.mine, labels.mineName, labels.keepMineHint, text.keepMine, versions.mine);
    side('theirs', text.theirs, labels.theirsName, labels.useTheirsHint, text.useTheirs, versions.theirs);
  }

  private drawOneSided(data: Extract<ConflictFileData, { mode: 'oneSided' }>): void {
    const { labels, versions } = this.options;
    const { kind, keeper } = data.info;
    const explain = text.oneSided;
    let sentence: string;
    switch (kind) {
      case 'deletedByUs':
        sentence = explain.deletedByUs(labels.mineName, labels.theirsName);
        break;
      case 'deletedByThem':
        sentence = explain.deletedByThem(labels.mineName, labels.theirsName);
        break;
      case 'addedByUs':
        sentence = explain.addedByUs(labels.mineName);
        break;
      case 'addedByThem':
        sentence = explain.addedByThem(labels.mineName, labels.theirsName);
        break;
      default:
        sentence = explain.bothDeleted;
    }
    this.el.createEl('p', { cls: 'mgit-resolver__explain', text: sentence });

    if (keeper === null) {
      this.button(this.el, explain.deleted, explain.deleteHint, () => {
        this.options.onChoose('mine');
      });
      return;
    }

    const preview = this.el.createDiv({ cls: 'mgit-whole__side' });
    preview.createDiv({ cls: 'mgit-conflict-card__heading' }).createSpan({ cls: 'mgit-conflict-card__name', text: explain.changedVersion });
    this.drawPreview(preview, keeper === 'mine' ? versions.mine : versions.theirs, data.info.path, false);

    const actions = this.el.createDiv({ cls: 'mgit-whole__actions' });
    this.button(actions, explain.keep, explain.keepHint, () => {
      this.options.onChoose(keeper);
    }, true);
    this.button(actions, explain.delete, explain.deleteHint, () => {
      this.options.onChoose(keeper === 'mine' ? 'theirs' : 'mine');
    });
  }

  // -- pieces ----------------------------------------------------------------------------------

  private button(parent: HTMLElement, label: string, hint: string, onClick: () => void, primary = false): void {
    const button = parent.createEl('button', { cls: primary ? 'mod-cta' : '', text: label, attr: { type: 'button', title: hint } });
    button.addEventListener('click', () => {
      if (button.getAttribute('aria-disabled') === 'true') return;
      onClick();
    });
    this.buttons.push(button);
  }

  /** An image as a picture, text as text, anything else as a size. `binary` is true for a file that is known not to be text. */
  private drawPreview(parent: HTMLElement, bytes: Uint8Array | null, path: string, binary: boolean): void {
    const box = parent.createDiv({ cls: 'mgit-whole__preview' });
    if (bytes === null) {
      box.createDiv({ cls: 'mgit-conflict-card__empty', text: text.whole.missing });
      return;
    }

    const imageType = imageTypeOf(path);
    if (imageType !== null && typeof URL.createObjectURL === 'function') {
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: imageType }));
      this.urls.push(url);
      box.createEl('img', { cls: 'mgit-whole__image', attr: { src: url, alt: path } });
      box.createDiv({ cls: 'mgit-whole__size', text: text.whole.size(bytes.length) });
      return;
    }

    const content = binary ? null : decodeUtf8(bytes);
    if (content !== null) {
      box.createDiv({ cls: 'mgit-conflict-card__text', text: normaliseLineBreaks(content) });
      return;
    }
    box.createDiv({ cls: 'mgit-whole__size', text: text.whole.size(bytes.length) });
    box.createDiv({ cls: 'mgit-conflict-card__empty', text: text.whole.noPreview });
  }
}
