/** Native alerts may invoke a callback after the screen or app state changed. */
export class DeleteConfirmation {
  private generation = 0;
  private pending = false;

  /** Start a confirmation; returns a ticket, or nothing if one is already open or the app is inactive. */
  open(active: boolean) {
    if (!active || this.pending) return undefined;
    this.pending = true;
    return ++this.generation;
  }

  /** Void the open confirmation, so its buttons do nothing. */
  cancel() {
    this.pending = false;
    ++this.generation;
  }

  /** True only for the current ticket while the app is still active. */
  accept(ticket: number, active: boolean) {
    if (!this.pending || ticket !== this.generation) return false;
    this.cancel();
    return active;
  }

  /** The user closed this alert without agreeing. */
  dismiss(ticket: number) {
    if (ticket === this.generation) this.cancel();
  }
}
