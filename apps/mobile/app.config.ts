import type { ConfigContext, ExpoConfig } from 'expo/config';
import { invitationHost } from './features/links/invite-host.js';

/** The build owner supplies Firebase configuration and the approved invitation host. */
export default function configure({ config }: ConfigContext): ExpoConfig {
  const file = process.env.CIRCLEUP_FIREBASE_ANDROID_CONFIG;
  const configuredHost = process.env.EXPO_PUBLIC_CIRCLEUP_INVITE_HOST;
  const host = invitationHost(configuredHost);
  if (configuredHost !== undefined && !host) throw new Error('Use a DNS host for EXPO_PUBLIC_CIRCLEUP_INVITE_HOST');
  return {
    ...config,
    name: config.name ?? 'CircleUp',
    slug: config.slug ?? 'circleup',
    android: {
      ...config.android,
      ...(file ? { googleServicesFile: file } : {}),
      ...(host ? { intentFilters: [
        ...config.android?.intentFilters ?? [],
        {
          action: 'VIEW', autoVerify: true,
          data: [{ scheme: 'https', host, path: '/join' }],
          category: ['BROWSABLE', 'DEFAULT'],
        },
      ] } : {}),
    },
  };
}
