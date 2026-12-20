# Browser workspaces

From the root install with pnpm install --frozen-lockfile. Run pnpm web
and pnpm admin separately on ports 5173 and 5174. See the
[learning path](../../learning/browser/README.md) and [group map guide](../../learning/PA-A06-group-maps.md).

The Groups page mounts Pavi's existing components in Vite development mode.
Use only synthetic demo accounts. Local Groups and Location require the
services on 8102 and 8105. A join link opens Groups with its token. Leaving
Groups stops map polling and resets the demo form. Production builds omit
the demo. The public admin landing page contains no privileged controls.

Run pnpm check. The workspace tests exercise invite extraction and initial
page selection. Use the optional Chrome script below to test a development
build with intercepted group and location responses.

~~~sh
npm install --prefix .tmp/ni-acceptance --ignore-scripts --no-audit --no-fund playwright-core@1
node tests/acceptance/groups-shell.mjs
~~~

Chrome must be installed. The test uses loopback Vite, no live user data.


NI-A01 local run on release 142825f passed 113 tests with 34 optional tests skipped. Chrome verified invite handling, map mounting and removal with fixture responses.
