import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// Source-contract checks only: Android keyguard/activity execution needs Mohan's corrected APK.
const directory = 'apps/mobile/modules/incoming-call/android/src/main/';
const ring = readFileSync(directory + 'java/circleup/incomingcall/CallRing.kt', 'utf8');
const activity = readFileSync(directory + 'java/circleup/incomingcall/IncomingCallActivity.kt', 'utf8');
const manifest = readFileSync(directory + 'AndroidManifest.xml', 'utf8');

function body(source, signature) {
  const start = source.indexOf('{', source.indexOf(signature));
  if (start < 0) throw Error('Missing Kotlin function ' + signature);
  let depth = 1;
  let end = start + 1;
  while (depth && end < source.length) {
    if (source[end] === '{') depth++;
    if (source[end] === '}') depth--;
    end++;
  }
  return source.slice(start + 1, end - 1);
}

it('routes notification Decline directly to the explicit Activity with the original expiry', () => {
  expect(ring).toMatch(/val decline = PendingIntent\.getActivity\([\s\S]*?IncomingCallActivity\.DECLINE/);
  expect(ring).toContain('.putExtra(IncomingCallActivity.EXPIRES_AT, expiresAt)');
  const follow = body(activity, 'private fun follow(');
  expect(follow).toContain('intent.getLongExtra(EXPIRES_AT, 0L)');
  expect(follow).toContain('if (!CallRing.isCurrent(until)) {');
  expect(follow).toContain('if (!CallRing.isCurrent(ringsUntil) && CallRing.expiresAt <= System.currentTimeMillis()) close()');
  expect(follow).toContain('DECLINE -> decline()');
});

it('keeps warm Decline in the existing listener and gates cold bootstrap behind keyguard', () => {
  const decline = body(activity, 'private fun decline(');
  expect(decline).toMatch(/if \(CallRing\.onChoice != null\) \{\s*CallRing\.choose\(this, answer = false, until = until\)\s*return/);
  expect(decline).toContain('if (declining || !CallRing.isCurrent(ringsUntil)) return');
  expect(decline.indexOf('CallRing.silence(this, until)')).toBeLessThan(decline.indexOf('lock.requestDismissKeyguard'));
  expect(decline).toMatch(/override fun onDismissCancelled\(\) \{\s*if \(ringsUntil == until && CallRing\.isCurrent\(until\)\) declining = false/);
  expect(decline).toMatch(/override fun onDismissError\(\) \{\s*if \(ringsUntil == until && CallRing\.isCurrent\(until\)\) declining = false/);
  const complete = body(activity, 'private fun completeDecline(');
  expect(complete).toContain('if (ringsUntil != until || !CallRing.isCurrent(until)) return');
  expect(complete).toMatch(/if \(lock.isKeyguardLocked\) \{\s*declining = false\s*return/);
  expect(complete.indexOf('CallRing.choose(this, answer = false, until = until)'))
    .toBeLessThan(complete.indexOf('CallRing.openApp(this)'));
  expect(complete).not.toContain('answer = true');
});

it('leaves the current call page and its pending decision unchanged when older intents or unlock callbacks arrive', () => {
  const follow = body(activity, 'private fun follow(');
  const staleIntent = body(follow, 'if (!CallRing.isCurrent(until))');
  expect(staleIntent).not.toMatch(/ringsUntil\s*=|declining\s*=/);
  expect(staleIntent).toContain('if (!CallRing.isCurrent(ringsUntil) && CallRing.expiresAt <= System.currentTimeMillis()) close()');
  expect(staleIntent).toMatch(/return\s*$/);
  const complete = body(activity, 'private fun completeDecline(');
  const staleGuard = complete.indexOf('if (ringsUntil != until || !CallRing.isCurrent(until)) return');
  expect(staleGuard).toBeGreaterThanOrEqual(0);
  expect(staleGuard).toBeLessThan(complete.indexOf('val lock'));
  expect(complete).not.toContain('close()');
});

it('silences without extending the deadline and rejects duplicate or replaced call choices', () => {
  const silence = body(ring, 'fun silence(');
  expect(silence).toContain('if (!isCurrent(until)) return false');
  expect(silence).not.toMatch(/expiresAt\s*=|closePage|removeCallbacks/);
  expect(ring).toContain('until > System.currentTimeMillis() && expiresAt == until');
  const choose = body(ring, 'fun choose(');
  expect(choose.indexOf('if (!isCurrent(until)) return')).toBeLessThan(choose.indexOf('choice = CallChoice(answer, until)'));
  expect(choose).toContain('stop(context)');
  expect(ring).toContain('choice.also { choice = null }?.takeIf { it.expiresAt > System.currentTimeMillis() }');
});

it('keeps generic locked-screen content and adds no Android permission or native authentication', () => {
  expect([...manifest.matchAll(/<uses-permission android:name="([^"]+)"/g)].map(match => match[1]))
    .toEqual(['android.permission.USE_FULL_SCREEN_INTENT', 'android.permission.SYSTEM_ALERT_WINDOW', 'android.permission.VIBRATE']);
  expect(ring).toContain('.setContentTitle("CircleUp")');
  expect(ring).toContain('.setContentText("Incoming call")');
  expect(activity).toContain('addView(text("Incoming call", 18f))');
  expect(ring + activity).not.toMatch(/refreshToken|Authorization|callId|groupId|callerName|userName/);
  expect(manifest).toMatch(/android:name="\.IncomingCallActivity"[\s\S]*?android:exported="false"/);
});
