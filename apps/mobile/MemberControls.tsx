import React from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import type { SignInControls } from '../../packages/member-ui/SignIn';

/** The native versions of the text, input and button that the shared screens expect. */
export const memberControls: SignInControls = {
  Line: ({ text }) => <Text accessibilityLiveRegion="polite" style={{ color: '#17192f', lineHeight: 21 }}>
    {text}
  </Text>,
  Field: ({ label, value, change, multiline, numeric }) => <View style={{ gap: 6 }}>
    <Text style={{ color: '#17192f', fontWeight: '600', fontSize: 13 }}>{label}</Text>
    <TextInput
      accessibilityLabel={label}
      value={value}
      onChangeText={change}
      autoCapitalize="none"
      multiline={multiline}
      keyboardType={numeric ? 'decimal-pad' : 'default'}
      style={{ padding: 14, borderWidth: 1, borderColor: '#8b8fa3', borderRadius: 14, color: '#17192f' }}
    />
  </View>,
  Button: ({ label, press, disabled }) => <Pressable
    accessibilityRole="button"
    accessibilityState={{ disabled }}
    onPress={press}
    disabled={disabled}
    style={({ pressed }) => ({
      minHeight: 48,
      borderRadius: 24,
      paddingHorizontal: 18,
      paddingVertical: 12,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: '#17192f',
      opacity: disabled || pressed ? 0.5 : 1,
    })}
  >
    <Text style={{ color: '#ffffff', fontWeight: '700', textAlign: 'center' }}>{label}</Text>
  </Pressable>,
};
