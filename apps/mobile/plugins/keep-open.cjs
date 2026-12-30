// Expo loads plugins with require().
/* eslint-disable @typescript-eslint/no-require-imports */
const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

// Android restarts the screen for every setting that is not listed. The sign-in lives only in
// memory, so a restart signs the member out and drops a running call.
const SETTINGS = ['fontScale', 'fontWeightAdjustment', 'density', 'locale', 'layoutDirection'];

/** Add the missing settings to the list the app handles itself. */
function keepOpen(existing = '') {
  return [...new Set([...existing.split('|').filter(Boolean), ...SETTINGS])].join('|');
}

/** Keep the app open when the member changes text size, display size or language. */
function withKeepOpen(config) {
  return withAndroidManifest(config, result => {
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(result.modResults);
    activity.$['android:configChanges'] = keepOpen(activity.$['android:configChanges']);
    return result;
  });
}

module.exports = withKeepOpen;
module.exports.keepOpen = keepOpen;
