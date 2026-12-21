# MO-A05 study notes

A03 accepts a private upload. A04 approves safe bytes. A05 lets current group
members select, upload, browse and download those approved images.

Follow one upload through packages/media-client/index.ts: reservation key,
exact bytes, Upload-Token, XHR progress, then a separate completion key. The
same attempt is retained for retries so a lost response does not create another
photo. The React hook aborts work on navigation and ignores late responses.

Follow a download through routes.ts and albums.ts: authenticate, check current
membership, check policy/status, select only approved or thumbnail, read bounded
bytes, recheck membership, and send no-store image/webp. A known photo ID or old
URL grants no access. Never serve original when the derivative is absent.

The web screen creates/revokes temporary object URLs. Native previews live only
in memory; explicit save/share creates a temporary private file and deletes it
after the OS share sheet finishes. Device validation remains pending.

A05 carries A01's unmerged login shell into this feature branch and uses the
Photos slot. accessToken shares concurrent token refresh and rejects a refresh
that completes after logout. No credentials are written to persistent storage.

Migration 005 indexes the album page. Cursor timestamps keep PostgreSQL's six
fractional digits: reducing them to JavaScript milliseconds can skip entries.
The filesystem removal regression test ensures deleting approved does not
accidentally delete original or leave the requested variant behind.

Study the README file map and run commands. Browser/DB tests prove local behavior;
synthetic Identity/Groups fixtures do not prove deployed integration or device UI.

Full approved-photo previews are available through View photo on web/native.
The preview is fetched with current bearer authorization and released on close.
Web uses a modal dialog; native uses a modal with back/close handling. Native
preview interaction still needs the deferred device acceptance.
