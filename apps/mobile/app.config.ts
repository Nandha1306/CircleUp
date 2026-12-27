import type { ConfigContext, ExpoConfig } from 'expo/config';

/** The native Firebase client configuration is supplied by the build owner. */
export default function configure({ config }: ConfigContext): ExpoConfig {
  const file = process.env.CIRCLEUP_FIREBASE_ANDROID_CONFIG;
  return {
    ...config,
    name: config.name ?? 'CircleUp',
    slug: config.slug ?? 'circleup',
    android: { ...config.android, ...(file ? { googleServicesFile: file } : {}) },
  };
}
