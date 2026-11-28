import { readCurrentBranch } from '../git/currentBranch';
import type { GitCommandRunner } from '../git/GitRunner';
import { parseStatusV2, STATUS_ARGS } from '../git/statusParser';
import { headKey } from '../repo/status';
import type { RepoStatus } from '../repo/types';

/**
 * Reads the status of one repository (technical plan 3.5). Read-only: it never takes the repository's
 * operation queue, so a refresh never waits for a commit and a commit never waits for a refresh.
 */
export class StatusService {
  constructor(private readonly runner: GitCommandRunner) {}

  /** The full status: the parsed `git status` plus whether a merge waits to be finished. */
  async read(): Promise<RepoStatus> {
    const [output, mergeHead] = await Promise.all([this.runner.read(STATUS_ARGS), this.quiet(['rev-parse', '-q', '--verify', 'MERGE_HEAD'])]);
    return { ...parseStatusV2(output), mergeInProgress: mergeHead !== '' };
  }

  /**
   * What HEAD points to right now, in the same form as `headKey` of a status: the commit id and the
   * branch name. A cheap way to notice a commit or a branch switch done outside Obsidian.
   */
  async readHeadKey(): Promise<string> {
    const [oid, branch] = await Promise.all([this.quiet(['rev-parse', '-q', '--verify', 'HEAD']), readCurrentBranch(this.runner)]);
    return headKey({ oid: oid === '' ? null : oid, head: branch });
  }

  /** True while a merge waits to be finished (`MERGE_HEAD` exists). A merge does not move HEAD, so a terminal merge only shows up here. */
  async readMergeInProgress(): Promise<boolean> {
    return (await this.quiet(['rev-parse', '-q', '--verify', 'MERGE_HEAD'])) !== '';
  }

  /** Runs a command that prints nothing, with a failing exit code, when the answer is "no". Returns the trimmed output, or `''`. */
  private async quiet(args: readonly string[]): Promise<string> {
    try {
      return (await this.runner.read(args)).trim();
    } catch {
      return '';
    }
  }
}
