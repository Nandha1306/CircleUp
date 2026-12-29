# 01 · Web and admin navigation

[Previous · Index](README.md) | [Next · Sessions](02-sessions.md)

Before, web mounted Groups directly. After sign-in the [web entry](../../apps/web/src.tsx)
passes the same Groups and Park components to [Workspace](../../packages/browser/Workspace.tsx).
The name of the selected screen lives in React state.

~~~tsx
if (name === 'Groups' && active !== name) return null;
~~~

The two conditions must both be true. Switching from Groups to another
screen removes the component, so Location can stop polling. Ordinary forms
stay mounted and hidden to preserve drafts. To add a screen, pass a named
element in pages and test its initial state.

~~~ts
if (url.pathname !== '/join' || !url.hash.slice(1)) return '';
~~~

For /join#sample, slice removes the hash character. The callback replaces the
current history entry before rendering. For /#help the function returns an
empty string without changing history. Test both in tests/workspace.test.ts.
The local demo uses synthetic accounts and must stay behind the development guard.

## Showing a complete invitation link

The Groups API returns only a path such as `/join#<token>`, without a website
address. To turn that path into a link a member can copy and open, screens pass
it through `inviteLink` in [invite-link.ts](../../packages/groups-ui/invite-link.ts):

~~~ts
/** Return a complete invitation URL when a web origin is known, otherwise keep the path. */
export function inviteLink(link: string, webOrigin?: string): string {
  if (!webOrigin) return link;

  return new URL(link, webOrigin).href;
}
~~~

The `?` in `webOrigin?: string` marks the second parameter as optional in
TypeScript, so it may be omitted (`undefined`). If `webOrigin` is missing or
empty, `!webOrigin` is true and the function returns `link` unchanged. Otherwise,
the browser's built-in `URL` class combines the path with the origin and `.href`
reads back the full string.

Concrete example:

- Input: `inviteLink('/join#sample', 'https://app.example')`
- Output: `'https://app.example/join#sample'`
- Without an origin: `inviteLink('/join#sample')` returns `'/join#sample'`

Because `/join#sample` starts with `/`, `new URL(link, webOrigin)` also ignores
any extra path in `webOrigin`, and if `link` is already a full URL it is left
unchanged.

Why the server returns only a path: the same Groups API serves different web
hosts (local development, staging, production) and the mobile app. Returning
only `/join#<token>` keeps the server and API contract independent of where the
web app is hosted. Web screens pass `location.origin`, while mobile passes the
optional `EXPO_PUBLIC_WEB_ORIGIN` setting because a phone cannot guess the web
host.

Why the token stays after `#`: the `#<token>` part is called a URL fragment.
Browsers do not send the fragment to the server when requesting a page, so the
secret token stays out of server URLs and request logs while `takeInvite` can
still read it in the browser and clear it from the address bar.

Known limitation: when running locally, `location.origin` is typically
`http://localhost:5173`. A link like `http://localhost:5173/join#<token>` opens
only on the same computer where that dev server is running, not on another
person's phone or computer.

## Keeping a call or a location share running across pages

The menu removes some pages (Groups, Location, Albums) when you leave them. That is
safe for a list, but it also hung up calls and stopped location sharing.

A busy page now says so, using
[hold.ts](../../packages/member-ui/hold.ts):

```ts
useWorkspaceHold(joined, 'You are in a call.');
```

`useWorkspaceHold` is a hook (a function React runs while drawing a component). While
the first value is `true` it registers a "hold" with
[Workspace.tsx](../../packages/browser/Workspace.tsx), and React runs the returned
cleanup when it turns `false`. The workspace keeps a held page mounted but `hidden`,
and shows the reason with a "Go to it" button. Mobile has no menu provider, so the
hook does nothing there.

"My circles" and "Live location" are the same screen. `sameAs={{ Location: 'Groups' }}`
tells the workspace to keep one copy for both. Two copies would let a member join two
calls, or let the hidden copy answer a ringing call.

Limit: closing the circle, hiding the tab (location) or reloading still ends them.
