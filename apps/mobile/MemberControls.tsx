import React from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import type { SignInControls } from '../../packages/member-ui/SignIn';

/** The native versions of the text, input and button that the shared screens expect. */
export const memberControls: SignInControls = {
  Line: ({ text, tone }) => <Text accessibilityRole={tone === 'error' ? 'alert' : undefined} accessibilityLiveRegion="polite" style={{ color: '#0e1b2d', lineHeight: 21 }}>
    {text}
  </Text>,
  Field: ({ label, value, change, multiline, numeric, disabled }) => <View style={{ gap: 6 }}>
    <Text style={{ color: '#0e1b2d', fontWeight: '600', fontSize: 13 }}>{label}</Text>
    <TextInput
      accessibilityLabel={label}
      editable={!disabled}
      value={value}
      onChangeText={change}
      autoCapitalize="none"
      multiline={multiline}
      keyboardType={numeric ? 'decimal-pad' : 'default'}
      style={{ padding: 14, borderWidth: 1, borderColor: '#a6afbf', borderRadius: 10, color: '#0e1b2d' }}
    />
  </View>,
  Button: ({ label, press, disabled }) => <Pressable
    accessibilityRole="button"
    accessibilityState={{ disabled }}
    onPress={press}
    disabled={disabled}
    style={({ pressed }) => ({
      minHeight: 48,
      borderRadius: 10,
      paddingHorizontal: 18,
      paddingVertical: 12,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: '#0e1b2d',
      opacity: disabled || pressed ? 0.5 : 1,
    })}
  >
    <Text style={{ color: '#ffffff', fontWeight: '700', textAlign: 'center' }}>{label}</Text>
  </Pressable>,
};
