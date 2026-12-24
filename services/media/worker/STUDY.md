# MO-A04 study notes

One photo passes through submitted, then ready or rejected. The worker reads
only private originals. It never trusts a file extension or just a JPEG signature.

1. image-consumer.ts reads the job and validates its IDs/type. It reclaims jobs
   left pending by a stopped worker.
2. image-worker.ts locks the album and photo, then checks the durable event-ID
   receipt. A completed event can be acknowledged without running it again.
3. image-processing.ts checks bytes and dimensions, fully decodes, auto-orients,
   re-encodes without metadata, and generates a small thumbnail.
4. Approved private keys, dimensions, ready status, photo.ready and the receipt
   commit together. If storage fails halfway, the transaction rolls back and the
   next run reuses identical immutable objects.
5. Unsafe input becomes rejected. Its quota is released once and cleanup is
   recorded durably. The API scheduler deletes it and retries failed deletions.
6. Only after commit does the consumer ACK the queue entry. A lost ACK replays
   safely. Five failed attempts send an operator-visible dead letter.

Migration 004 stores derivative keys and dimensions, worker receipts and failed
attempt counts. Docker now includes a worker command and Linux Sharp native
packages. src/objects.ts accepts only original/approved/thumbnail private keys;
no user-provided arbitrary object path is accepted. uploads.ts retries rejected
object cleanup using its existing scheduler.

Use the worker README for commands, configuration, limits and recovery.
A03 PR #28 is the dependency. A04 stays on its own feature branch; deployed
handoff, mobile testing and reviewer approval are separate pending acceptance.
