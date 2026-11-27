import { type BranchNameProblem, findBranchNameProblem } from '../../core/services/branchName';
import { setColourDot } from '../../shared/ColourDot';
import { describeNameProblem } from '../branchErrors';
import { STRINGS } from '../strings';

let fieldSequence = 0;

export interface NameFieldOptions {
  label: string;
  placeholder?: string;
  initial?: string;
  /** Names of the branches that exist, to catch a name that is taken. */
  existing: readonly string[];
  /** Called after every change, with the problem (or null) for the trimmed text. */
  onChange: (name: string, problem: BranchNameProblem | null) => void;
  /** Called when Enter is pressed in the field. */
  onEnter: () => void;
}

export interface NameField {
  readonly inputEl: HTMLInputElement;
  /** The name as typed, without white space around it. */
  value(): string;
  /** The problem with the current name, or null when it is fine. */
  problem(): BranchNameProblem | null;
}

/**
 * A text field for a branch name with live validation (functional plan 7.2): the explanation of what is wrong
 * shows under the field as the user types, and is announced to screen readers.
 */
export function renderNameField(parent: HTMLElement, options: NameFieldOptions): NameField {
  const id = `mgit-name-${++fieldSequence}`;
  const wrapper = parent.createDiv({ cls: 'mgit-field' });
  wrapper.createEl('label', { cls: 'mgit-field__label', text: options.label, attr: { for: id } });
  const inputEl = wrapper.createEl('input', {
    cls: 'mgit-field__input',
    attr: {
      id,
      type: 'text',
      placeholder: options.placeholder ?? '',
      autocomplete: 'off',
      spellcheck: 'false',
      'aria-describedby': `${id}-message`,
    },
  });
  inputEl.value = options.initial ?? '';
  const message = wrapper.createDiv({ cls: 'mgit-field__message', attr: { id: `${id}-message`, role: 'status', 'aria-live': 'polite' } });

  const problem = (): BranchNameProblem | null => findBranchNameProblem(inputEl.value.trim(), options.existing);
  const update = (): void => {
    const name = inputEl.value.trim();
    const found = problem();
    // An empty field is not an error yet: it only keeps the button off.
    const showError = found !== null && name !== '';
    message.setText(showError ? describeNameProblem(found) : '');
    message.toggleClass('mgit-field__message--error', showError);
    inputEl.setAttr('aria-invalid', showError ? 'true' : null);
    options.onChange(name, found);
  };
  inputEl.addEventListener('input', update);
  inputEl.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    options.onEnter();
  });
  update();

  return { inputEl, value: () => inputEl.value.trim(), problem };
}

export interface SwatchesOptions {
  palette: readonly string[];
  selected: string | null;
  onSelect: (colour: string) => void;
}

/** A row of colour buttons (a radio group). A selected colour that is not in the palette (an old choice) is added at the front. */
export function renderSwatches(parent: HTMLElement, options: SwatchesOptions): { select(colour: string): void } {
  const colours = options.selected !== null && !options.palette.includes(options.selected) ? [options.selected, ...options.palette] : [...options.palette];
  const group = parent.createDiv({ cls: 'mgit-swatches', attr: { role: 'radiogroup', 'aria-label': STRINGS.createBranch.colourLabel } });
  const buttons = new Map<string, HTMLButtonElement>();
  let current = options.selected;

  const apply = (): void => {
    for (const [colour, button] of buttons) {
      const checked = colour === current;
      button.setAttr('aria-checked', String(checked));
      button.setAttr('tabindex', checked || (current === null && colour === colours[0]) ? '0' : '-1');
      button.toggleClass('mgit-swatch--selected', checked);
    }
  };
  colours.forEach((colour, index) => {
    const button = group.createEl('button', {
      cls: 'mgit-swatch',
      attr: { type: 'button', role: 'radio', 'aria-label': STRINGS.createBranch.colourSwatch(index + 1), title: colour },
    });
    setColourDot(button, colour);
    button.addEventListener('click', () => {
      current = colour;
      apply();
      options.onSelect(colour);
    });
    button.addEventListener('keydown', (event) => {
      const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
      if (step === 0) return;
      event.preventDefault();
      const next = colours[(index + step + colours.length) % colours.length];
      if (next !== undefined) buttons.get(next)?.click();
      if (next !== undefined) buttons.get(next)?.focus();
    });
    buttons.set(colour, button);
  });
  apply();

  return {
    select(colour: string): void {
      current = colour;
      apply();
    },
  };
}
