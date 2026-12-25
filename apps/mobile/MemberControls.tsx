import React from 'react';
import { Button, Text, TextInput } from 'react-native';
import type { SignInControls } from '../../packages/member-ui/SignIn';

/** The native versions of the text, input and button that the shared screens expect. */
export const memberControls: SignInControls = {
  Line: ({ text }) => <Text accessibilityLiveRegion="polite">{text}</Text>,
  Field: ({ label, value, change }) => <TextInput
    accessibilityLabel={label}
    placeholder={label}
    value={value}
    onChangeText={change}
    autoCapitalize="none"
    style={{ padding: 14, borderWidth: 1, borderColor: '#d8c7ad', borderRadius: 12 }}
  />,
  Button: ({ label, press, disabled }) => <Button
    title={label}
    onPress={press}
    disabled={disabled}
    color="#181818"
  />,
};
