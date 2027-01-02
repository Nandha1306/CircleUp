// Expo loads config plugins through CommonJS.
/* eslint-disable @typescript-eslint/no-require-imports */
const { withGradleProperties } = require('expo/config-plugins');

/** SDK CMake 3.31.6 includes a Ninja version that understands Windows long paths. */
function windowsCmake(properties, platform = process.platform) {
  if (platform !== 'win32' || properties.some(row => row.type === 'property' && row.key === 'android.cmakeVersion')) {
    return properties;
  }

  return [...properties, { type: 'property', key: 'android.cmakeVersion', value: '3.31.6' }];
}

/** Keep the toolchain override local to Windows prebuilds; other hosts retain Expo's default. */
function withWindowsCmake(config) {
  return withGradleProperties(config, result => {
    result.modResults = windowsCmake(result.modResults);
    return result;
  });
}

module.exports = withWindowsCmake;
module.exports.windowsCmake = windowsCmake;
