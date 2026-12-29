import React, { useRef, type ComponentRef } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { maxMessageLength, useChat, type ChatProps } from '../../../packages/chat-ui/useChat';
import { memberControls } from '../MemberControls';

const { Button, Line } = memberControls;
// This is a request identifier, scoped to the signed-in sender by Groups.
const makeKey = () => 'chat-' + Date.now() + '-' + Math.random().toString(36).slice(2);

/** Phone chat of one circle. */
export function GroupChat(props: ChatProps) {
  const chat = useChat(props, makeKey);
  const thread = useRef<ComponentRef<typeof ScrollView>>(null);
  const followed = useRef<string | undefined>(undefined);
  const newest = chat.messages?.at(-1)?.id;

  return <View style={styles.panel}>
    <Text accessibilityRole="header" style={styles.heading}>Chat</Text>
    {chat.error ? <Text accessibilityRole="alert" style={styles.error}>{chat.error}</Text> : null}
    {chat.error && !chat.denied && !chat.messages
      ? <Button label="Try again" disabled={false} press={chat.retry} />
      : null}
    {!chat.denied && !chat.chatDisabled && <>
      {!chat.messages && !chat.error && <Line text="Loading messages…" />}
      {chat.messages?.length === 0 && <Line text="No messages yet. Say hello!" />}
      <ScrollView
        ref={thread}
        nestedScrollEnabled
        keyboardShouldPersistTaps="handled"
        style={styles.thread}
        contentContainerStyle={styles.messages}
        onContentSizeChange={() => {
          // Follow the conversation only when a new message arrives, not when older ones load on top.
          if (followed.current === newest) return;
          followed.current = newest;
          thread.current?.scrollToEnd({ animated: false });
        }}
      >
        {chat.hasOlder && <Button label="Older messages" disabled={chat.busy} press={() => void chat.older()} />}
        {chat.messages?.map(message => <View key={message.id} style={[styles.message, message.mine && styles.mine]}>
          <Text style={styles.author}>{message.author} · {message.time}</Text>
          <Text style={styles.body}>{message.body}</Text>
          {message.canDelete && (chat.confirming === message.id ? <View accessibilityRole="alert">
            <Text>Delete for everyone?</Text>
            <Button label="Yes, delete" disabled={chat.busy} press={() => void chat.remove(message.id)} />
            <Button label="Keep" disabled={false} press={() => chat.setConfirming(undefined)} />
          </View> : <Text
            accessibilityRole="button"
            accessibilityLabel={`Delete message from ${message.author}: ${message.body.slice(0, 40)}`}
            style={styles.remove}
            onPress={() => chat.setConfirming(message.id)}
          >
            Delete
          </Text>)}
        </View>)}
      </ScrollView>
      <TextInput
        accessibilityLabel="Message"
        placeholder="Message"
        multiline
        maxLength={maxMessageLength}
        value={chat.draft}
        onChangeText={chat.setDraft}
        style={styles.input}
      />
      <Button label="Send" disabled={chat.busy || !chat.draft.trim()} press={() => void chat.send()} />
    </>}
  </View>;
}

const styles = StyleSheet.create({
  panel: { padding: 16, borderRadius: 18, backgroundColor: '#f7f8fb', gap: 12 },
  heading: { color: '#17192f', fontSize: 24, fontWeight: '700' },
  error: { color: '#8d2922' },
  thread: { maxHeight: 420 },
  messages: { gap: 10 },
  message: { alignSelf: 'flex-start', maxWidth: '85%', padding: 12, borderRadius: 14, backgroundColor: '#ffffff' },
  mine: { alignSelf: 'flex-end', backgroundColor: '#e1eadf' },
  author: { color: '#2348d6', fontSize: 13, fontWeight: '600' },
  body: { color: '#17192f', fontSize: 16, marginTop: 4 },
  remove: { color: '#62594d', fontSize: 13, paddingVertical: 10, textDecorationLine: 'underline' },
  input: {
    minHeight: 48,
    maxHeight: 140,
    padding: 12,
    borderWidth: 1,
    borderColor: '#8b8fa3',
    color: '#17192f',
    borderRadius: 10,
  },
});
