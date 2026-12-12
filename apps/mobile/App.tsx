import React from 'react';
import { View, Text, StyleSheet } from 'react-native';

export default function App() {
  return (
    <View style={styles.shell}>
      <Text style={styles.brand}>CircleUp</Text>
      <Text>Stage A · Mobile workspace</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  shell: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 12 },
  brand: { fontSize: 32, fontWeight: '700', color: '#0F3D5E' },
});
