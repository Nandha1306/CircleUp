import './features/calls/setup';
import './features/location/native';
import { registerRootComponent } from 'expo';
import { Appearance } from 'react-native';
import App from './App';

// The screens have a light design only. In dark mode Android would draw field hints in light grey on white.
Appearance.setColorScheme('light');

// Tell Expo which component is the root of the app.
registerRootComponent(App);
