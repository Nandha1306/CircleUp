import { registerGlobals } from '@livekit/react-native';

// LiveKit needs native WebRTC classes before any call code runs.
registerGlobals();
