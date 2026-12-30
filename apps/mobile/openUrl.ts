import { Alert, Linking } from 'react-native';

/** Open a link, such as an invitation or a map position, in the member's own apps. */
export function openUrl(url: string) {
  void Linking.openURL(url).catch(() => {
    Alert.alert('Could not open the link', 'No app on this phone could open it.');
  });
}
