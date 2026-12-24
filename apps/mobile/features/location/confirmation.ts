/** A native alert can outlive the screen or the app's active state. */
export class ShareConfirmation {
  private generation = 0;
  private pending = false;

  open(active: boolean) {
    if (!active || this.pending) return undefined;
    this.pending = true;
    return ++this.generation;
  }

  cancel() {
    this.pending = false;
    ++this.generation;
  }

  accept(ticket: number, active: boolean) {
    if (!this.pending || ticket !== this.generation) return false;
    this.cancel();
    return active;
  }

  dismiss(ticket: number) {
    if (ticket === this.generation) this.cancel();
  }
}
