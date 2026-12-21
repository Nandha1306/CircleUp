# Web shared album

The regular member workspace includes an Albums tab alongside Inbox. It uses the existing browser session and group list. See the [release integration lesson](../../learning/media/02-album-integration.md) for session and navigation behavior.

Run `pnpm web --mode album` alongside `pnpm media:album:demo` for the isolated
local flow, or use the existing `--mode gateway` with verified development TLS.
Sign in, choose a group, select a supported image, upload and wait for Ready.
Download fetches approved bytes again with current authorization.

The [MO-A05 guide](../../services/media/album/README.md) explains prerequisites,
files, retry/authentication handling, evidence and pending deployment/device work.
The [study notes](../../services/media/album/STUDY.md) follow one upload/download.
