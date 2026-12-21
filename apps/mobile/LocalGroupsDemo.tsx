import { Park } from './Park';
import React from 'react';
import { ScrollView, Text, TextInput, Button } from 'react-native';
import { Groups } from '../../packages/groups-ui/Groups';
export default function LocalGroupsDemo() {
  return (
    <ScrollView
      contentContainerStyle={{ padding: 24, paddingVertical: 60, gap: 12 }}
    >
      <Text style={{ fontSize: 32, fontWeight: '700', color: '#10384b' }}>
        CircleUp
      </Text>
      {__DEV__ ? (
        <Groups
          MapView={Park}
          origin="http://127.0.0.1:8102"
          Line={({ text }) => (
            <Text
              accessibilityLiveRegion="polite"
              style={{ fontSize: 18, fontWeight: '600' }}
            >
              {text}
            </Text>
          )}
          Field={({ label, value, change }) => (
            <TextInput
              accessibilityLabel={label}
              placeholder={label}
              value={value}
              onChangeText={change}
              autoCapitalize="none"
              style={{
                padding: 14,
                borderWidth: 1,
                borderRadius: 10,
                borderColor: '#92abb6',
              }}
            />
          )}
          Button={({ label, press, disabled }) => (
            <Button
              title={label}
              onPress={press}
              disabled={disabled}
              color="#13576a"
            />
          )}
        />
      ) : (
        <Text>Stage A · Mobile workspace</Text>
      )}
    </ScrollView>
  );
}
