import type { ExpenseDraft } from './form';

/** Remove selections that are no longer on the joined roster. */
export function reconcileStudents(draft: ExpenseDraft, students: { userId: string }[]): ExpenseDraft {
  const ids = new Set(students.map(student => student.userId));
  return {
    ...draft,
    participants: Object.fromEntries(
      Object.entries(draft.participants).filter(([id]) => ids.has(id)),
    ),
  };
}

/** A timeout or rate limit may come after a successful write. Keep its retry key. */
export function definitiveSplitFailure(status: number) {
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

/** Keep the same key while the outcome of a particular split is uncertain. */
export class SplitAttempts {
  private keys = new Map<string, string>();

  keyFor(fingerprint: string, create: () => string) {
    const key = this.keys.get(fingerprint) ?? create();
    this.keys.set(fingerprint, key);
    return key;
  }

  failed(fingerprint: string, status: number) {
    if (definitiveSplitFailure(status)) this.keys.delete(fingerprint);
  }

  completed(fingerprint: string) {
    this.keys.delete(fingerprint);
  }

  clear() {
    this.keys.clear();
  }
}
