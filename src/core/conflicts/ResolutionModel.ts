import { buildResolved, type ConflictSegment, conflictsOf, type Decision, detectLineBreak, resolveConflict, type Segment } from './parseConflicts';

/** A decision with the conflict it belongs to (the block as it stood in the file), so it can be carried over to a fresh reading of the file. */
export interface CarriedDecision {
  raw: string;
  decision: Decision;
}

/**
 * The decisions a user has made about the conflicts of one file, and the result they give (functional plan 10.2).
 * Pure state: the resolver view draws it and the buttons call it.
 */
export class ResolutionModel {
  readonly conflicts: readonly ConflictSegment[];
  private readonly decisions: (Decision | null)[];
  private readonly lineBreak: '\n' | '\r\n';

  constructor(readonly segments: readonly Segment[]) {
    this.conflicts = conflictsOf(segments);
    this.decisions = this.conflicts.map(() => null);
    this.lineBreak = detectLineBreak(segments);
  }

  /** Number of conflicts in the file. */
  get total(): number {
    return this.conflicts.length;
  }

  /** Number of conflicts that have a decision. */
  get decided(): number {
    return this.decisions.filter((decision) => decision !== null).length;
  }

  /** True when every conflict has a decision (also when the file has none). */
  get complete(): boolean {
    return this.decided === this.total;
  }

  decisionFor(index: number): Decision | null {
    return this.decisions[index] ?? null;
  }

  decide(index: number, decision: Decision): void {
    if (index >= 0 && index < this.decisions.length) this.decisions[index] = decision;
  }

  /** Settles every conflict the same way ("Keep mine for all", "Use theirs for all"). */
  decideAll(kind: 'mine' | 'theirs'): void {
    for (let index = 0; index < this.decisions.length; index += 1) this.decisions[index] = { kind };
  }

  /** The decisions made so far, each with its conflict. */
  snapshot(): CarriedDecision[] {
    return this.conflicts.flatMap((conflict, index) => {
      const decision = this.decisions[index];
      return decision ? [{ raw: conflict.raw, decision }] : [];
    });
  }

  /**
   * Takes over decisions from an earlier reading of the file, for the conflicts that read exactly the same now (the file was read again
   * because it changed). A conflict that changed has to be decided again. Returns how many decisions were kept.
   */
  inherit(earlier: readonly CarriedDecision[]): number {
    const pool = [...earlier];
    let kept = 0;
    this.conflicts.forEach((conflict, index) => {
      const at = pool.findIndex((entry) => entry.raw === conflict.raw);
      const found = pool[at];
      if (!found) return;
      this.decisions[index] = found.decision;
      pool.splice(at, 1);
      kept += 1;
    });
    return kept;
  }

  /** The text the decision of one conflict gives, or null while it has none. */
  resultOf(index: number): string | null {
    const conflict = this.conflicts[index];
    const decision = this.decisions[index];
    return conflict && decision ? resolveConflict(conflict, decision, this.lineBreak) : null;
  }

  /** The whole file with every conflict settled. Throws `UndecidedConflictError` while some conflict has no decision. */
  build(): string {
    return buildResolved(this.segments, this.decisions);
  }
}
