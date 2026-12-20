# 01 · Web and admin navigation

[Previous · Index](README.md) | [Next · Run the browser checks](../../packages/browser/README.md)

Before, web mounted Groups directly. Now the [web entry](../../apps/web/src.tsx)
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
