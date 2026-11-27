/**
 * Why a branch name cannot be used, as a code the user interface turns into a plain-language message.
 * These are git's rules for ref names (`git check-ref-format`), checked without starting git so the
 * dialog can validate while the user types. The service still asks git itself before it creates anything.
 */
export type BranchNameProblem =
  | { code: 'empty' }
  | { code: 'spaces' }
  | { code: 'badCharacters'; characters: string[] }
  | { code: 'controlCharacters' }
  | { code: 'doubleDot' }
  | { code: 'atBrace' }
  | { code: 'onlyAt' }
  | { code: 'startsWithDash' }
  | { code: 'startsWithSlash' }
  | { code: 'endsWithSlash' }
  | { code: 'doubleSlash' }
  | { code: 'endsWithDot' }
  | { code: 'endsWithLock' }
  | { code: 'partStartsWithDot' }
  | { code: 'reserved' }
  /** Anything else that git refuses. */
  | { code: 'invalid' }
  | { code: 'exists'; name: string }
  /** An existing branch is a folder-like prefix of the new name: `feature` blocks `feature/intro`. */
  | { code: 'insideExisting'; name: string }
  /** The new name is a folder-like prefix of an existing branch: `feature` blocks an existing `feature/intro`. */
  | { code: 'containsExisting'; name: string };

/** Characters git never accepts in a name, in the order they are listed to the user. */
const BAD_CHARACTERS = ['~', '^', ':', '?', '*', '[', '\\'] as const;

// eslint-disable-next-line no-control-regex -- control characters are exactly what is being detected
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * Looks for the first problem with `name`. Pass the names of the branches that exist (local ones) to
 * also catch a name that is taken, or that git cannot store next to an existing one. The name is
 * checked as typed: callers trim it first. Returns null when the name is fine.
 */
export function findBranchNameProblem(name: string, existing: readonly string[] = []): BranchNameProblem | null {
  if (name === '') return { code: 'empty' };
  if (/\s/.test(name)) return { code: 'spaces' };
  if (CONTROL.test(name)) return { code: 'controlCharacters' };

  const characters = BAD_CHARACTERS.filter((character) => name.includes(character));
  if (characters.length > 0) return { code: 'badCharacters', characters };

  if (name === '@') return { code: 'onlyAt' };
  if (name === 'HEAD') return { code: 'reserved' };
  if (name.startsWith('-')) return { code: 'startsWithDash' };
  if (name.startsWith('/')) return { code: 'startsWithSlash' };
  if (name.endsWith('/')) return { code: 'endsWithSlash' };
  if (name.includes('//')) return { code: 'doubleSlash' };
  if (name.includes('..')) return { code: 'doubleDot' };
  if (name.includes('@{')) return { code: 'atBrace' };
  if (name.endsWith('.')) return { code: 'endsWithDot' };
  const parts = name.split('/');
  if (parts.some((part) => part.endsWith('.lock'))) return { code: 'endsWithLock' };
  if (parts.some((part) => part.startsWith('.'))) return { code: 'partStartsWithDot' };

  // File systems of Windows and macOS do not tell `Intro` and `intro` apart, so neither does this check.
  const lower = name.toLowerCase();
  for (const other of existing) {
    const otherLower = other.toLowerCase();
    if (otherLower === lower) return { code: 'exists', name: other };
    if (lower.startsWith(`${otherLower}/`)) return { code: 'insideExisting', name: other };
    if (otherLower.startsWith(`${lower}/`)) return { code: 'containsExisting', name: other };
  }
  return null;
}

/** Thrown by the branch service when a name is not valid. Carries the reason for the message. */
export class InvalidBranchNameError extends Error {
  constructor(readonly problem: BranchNameProblem) {
    super(`Invalid branch name (${problem.code}).`);
    this.name = 'InvalidBranchNameError';
  }
}
