import { Alert, Linking } from 'react-native';

/** Open an invitation link in the member's own email, SMS or WhatsApp app. */
export function openUrl(url: string) {
  void Linking.openURL(url).catch(() => {
    Alert.alert('Could not open the app', 'Copy the invitation link instead.');
  });
}
