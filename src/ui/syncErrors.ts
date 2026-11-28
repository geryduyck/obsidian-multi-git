import { gitErrorDetails,type GitErrorKind } from '../core/services/errorKind';
import { SyncBlockedError } from '../core/services/SyncService';
import { identityMessage } from './branchErrors';
import type { ErrorDetails } from './modals/ErrorDetailsModal';
import { STRINGS } from './strings';

const text = STRINGS.sync.errors;

/** What the user is told about a failed fetch, pull or push, and what "Show details" shows. */
export interface SyncErrorDescription {
  /** A plain-language sentence. Never git's own words. */
  message: string;
  /** The raw output for the "Show details" dialog. Null when there is nothing to show beyond the message. */
  details: ErrorDetails | null;
  /** The error was a push that the remote rejected because it has newer work. The notice offers a Pull button. */
  nonFastForward: boolean;
}

/**
 * Progress lines (`Receiving objects:  45% (9/20)`) are rewritten in place on a terminal and arrive as many lines
 * here. Only the final line of each phase (the one that ends with "done") is worth reading.
 */
const PROGRESS_LINE = /^(?:remote: )?[A-Za-z][A-Za-z ]*:\s+\d{1,3}% \(\d+\/\d+\)/;

/** Makes what git printed readable: progress noise is dropped, carriage returns become new lines. The original stays on the error. */
export function tidyGitOutput(raw: string): string {
  const lines = raw.split(/\r\n|\r|\n/);
  const kept = lines.filter((line) => !PROGRESS_LINE.test(line) || /done\.?$/.test(line.trim()));
  return kept.join('\n').trim();
}

/** The sentence for a failure, by what went wrong (functional plan 8, technical plan 3.2). */
export function describeSyncError(error: unknown, options: { remote: string }): SyncErrorDescription {
  if (error instanceof SyncBlockedError) {
    const message = error.reason === 'detached' ? text.detached : error.reason === 'missing' ? text.missingBranch : text.noCommits;
    return { message, details: null, nonFastForward: false };
  }

  const details = gitErrorDetails(error);
  if (details === null) {
    const detail = error instanceof Error ? error.message : String(error);
    return { message: text.unknown, details: { summary: text.unknown, command: null, output: detail }, nonFastForward: false };
  }

  const message = messageFor(details.kind, options.remote);
  return {
    message,
    nonFastForward: details.kind === 'nonFastForward',
    details: {
      summary: message,
      command: details.args.length > 0 ? `git ${details.args.join(' ')}` : null,
      output: tidyGitOutput(details.stderr),
    },
  };
}

function messageFor(kind: GitErrorKind, remote: string): string {
  switch (kind) {
    case 'noRemote':
      return text.noRemote(remote);
    case 'identity':
      // The pull merged and the merge commit needs a name and an email address.
      return identityMessage();
    case 'auth':
    case 'nonFastForward':
    case 'noUpstream':
    case 'timeout':
    case 'network':
    case 'conflict':
    case 'dirtyTree':
    case 'notARepo':
    case 'gitMissing':
      return text[kind];
    case 'unknown':
      return text.unknown;
  }
}
