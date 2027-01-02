import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { MoneyParts } from '../../../../packages/expenses-ui/Expenses';
import { moneyLabel } from '../../../../packages/expenses-ui/Expenses';
import { colours, Pill } from './phoneUi';

/** Arrange the existing expense controls without changing their calculations or requests. */
export function MoneyLayout(parts: MoneyParts) {
  const [adding, setAdding] = useState(false);
  const own = parts.balances.find(row => row.userId === parts.selfId)?.netMinor ?? '0';
  const headline = own === '0' ? 'You’re settled up' : own.startsWith('-') ? 'You owe' : 'You get back';
  const detail = Boolean(parts.detail);

  return <View style={styles.stack}>
    {parts.status}
    {parts.currency && <>
      <View style={[styles.stack, (adding || detail) && styles.hidden]}>
        <Text accessibilityRole="header" style={styles.title}>Money</Text>
        <View style={styles.balance}>
          <View style={styles.gaugeClip} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <View style={styles.gauge} />
          </View>
          <Text style={styles.amount}>{moneyLabel(parts.currency, own.replace(/^-/, ''))}</Text>
          <Text style={styles.muted}>{headline}</Text>
        </View>
        <Pill label="Add expense" press={() => setAdding(true)} />
        <View style={styles.card}>{parts.settle}</View>
        <View style={styles.card}>{parts.expenses}</View>
        <View style={styles.card}>{parts.history}</View>
      </View>
      {detail && <View style={styles.card}>{parts.detail}</View>}
      <View style={[styles.stack, (!adding || detail) && styles.hidden]}>
        <Pill tone="grey" label="Back to money" press={() => setAdding(false)} />
        {parts.add}
      </View>
    </>}
  </View>;
}

const styles = StyleSheet.create({
  stack: { gap: 14 },
  hidden: { display: 'none' },
  title: { color: colours.navy, fontSize: 25, fontWeight: '700' },
  card: { backgroundColor: '#fff', borderWidth: 1, borderColor: colours.border, borderRadius: 18, padding: 16, gap: 12 },
  balance: { backgroundColor: '#fff', borderWidth: 1, borderColor: colours.border, borderRadius: 18, padding: 20, alignItems: 'center', gap: 10 },
  gaugeClip: { width: 220, height: 110, overflow: 'hidden' },
  gauge: { width: 220, height: 220, borderWidth: 17, borderRadius: 110, borderColor: colours.navy, borderRightColor: colours.yellow },
  amount: { color: colours.navy, fontSize: 30, fontWeight: '700', marginTop: -45 },
  muted: { color: colours.muted, fontSize: 13 },
});
