import React, { useRef, type ComponentRef } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { maxMessageLength, useChat, type ChatProps } from '../../../packages/chat-ui/useChat';
import { ChatPhoto, PhotoDraft } from './ChatPhoto';
import { memberControls } from '../MemberControls';
import { Sheet, StateView } from './shell/phoneUi';
import { useMessageReport } from '../../../packages/chat-ui/useMessageReport';
import { useChatShown } from './useChatShown';

const { Button, Line } = memberControls;
// This is a request identifier, scoped to the signed-in sender by Groups.
const makeKey = () => 'chat-' + Date.now() + '-' + Math.random().toString(36).slice(2);

/** Phone chat of one circle. */
export function GroupChat(props: ChatProps) {
  const chat = useChat(props, makeKey, useChatShown);
  const report = useMessageReport(props, makeKey);
  const thread = useRef<ComponentRef<typeof ScrollView>>(null);
  const followed = useRef<string | undefined>(undefined);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const newest = chat.messages?.at(-1)?.id;
  const target = chat.messages?.find(message => message.id === chat.confirming);

  return <View style={styles.panel}>
    <Text accessibilityRole="header" style={styles.heading}>Chat</Text>
    {chat.chatDisabled ? <StateView
      state="error"
      title="Chat is turned off"
      text={chat.error}
      action="Try again"
      onAction={chat.retry}
    /> : chat.removed ? <StateView state="removed" text={`You left ${props.groupName} or the owner removed you.`} />
      : chat.error && !chat.denied && !chat.messages
        ? <StateView state="error" title="We couldn’t load the chat" onAction={chat.retry} />
        : chat.error ? <Text accessibilityRole="alert" style={styles.error}>{chat.error}</Text> : null}
    {!chat.denied && !chat.chatDisabled && <>
      {!chat.messages && !chat.error && <StateView state="loading" title="Loading messages" />}
      {chat.messages?.length === 0 && <StateView
        state="empty"
        title="No messages yet"
        text={`Say hello. Everyone in ${props.groupName} will see it.`}
        action="Write a message"
        onAction={() => input.current?.focus()}
      />}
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
          {message.photoId ? <ChatPhoto
            client={chat.photo.client}
            groupId={props.groupId}
            photoId={message.photoId}
            author={message.author}
          /> : null}
          {message.body ? <Text style={styles.body}>{message.body}</Text> : null}
          {message.seenBy ? <Text style={styles.count}>Seen by {message.seenBy}</Text> : null}
          {!message.mine && <Text
            accessibilityRole="button"
            accessibilityLabel={`Report message from ${message.author}`}
            accessibilityState={{ disabled: report.busy }}
            disabled={report.busy}
            style={[styles.remove, styles.report, report.busy && styles.dimmed]}
            onPress={() => report.choose(message.id)}
          >
            Report
          </Text>}
          {report.target === message.id && <View>
            <Text>Reason for reporting</Text>
            <TextInput accessibilityLabel="Reason for reporting" maxLength={1000} value={report.reason}
              editable={!report.busy} onChangeText={report.edit} style={styles.body} />
            <Button label="Send report" disabled={report.busy || !report.reason.trim()} press={() => void report.send()} />
            <Button label="Cancel report" disabled={report.busy} press={() => report.choose()} />
          </View>}
          {message.canDelete && <Text
            accessibilityRole="button"
            accessibilityLabel={message.body
              ? `Delete message from ${message.author}: ${message.body.slice(0, 40)}`
              : `Delete photo from ${message.author}`}
            style={styles.remove}
            onPress={() => chat.setConfirming(message.id)}
          >
            Delete
          </Text>}
        </View>)}
      </ScrollView>
      <Text accessibilityLiveRegion="polite" style={styles.typing}>{chat.typingText}</Text>
      {report.message ? <Line text={report.message} /> : null}
      <TextInput
        ref={input}
        accessibilityLabel="Message"
        placeholder="Message"
        multiline
        maxLength={maxMessageLength}
        value={chat.draft}
        onChangeText={chat.setDraft}
        style={styles.input}
      />
      <PhotoDraft photo={chat.photo} />
      <Button
        label="Send"
        disabled={chat.busy || (!chat.draft.trim() && !chat.photo.chosen)}
        press={() => void chat.send()}
      />
      <Text style={styles.count}>
        {chat.draft.length.toLocaleString('en-US')} of {maxMessageLength.toLocaleString('en-US')}
      </Text>
      {chat.confirming && chat.messages ? <Sheet
        title={!target ? 'This message is already gone'
          : chat.removeFailed ? 'We couldn’t delete the message'
            : target.body ? 'Delete this message?' : 'Delete this photo?'}
        onClose={() => chat.setConfirming(undefined)}
      >
        {!target ? <Line text="Someone deleted it before you did." /> : <>
          {target.body ? <Text style={styles.body}>“{target.body}”</Text> : null}
          {target.photoId ? <Line text="The photo stays in the circle’s album." /> : null}
          <Line text={chat.busy ? 'Deleting the message…'
            : chat.removeFailed ? 'Check your connection. Nothing you did is lost.'
              : `Everyone in ${props.groupName} will stop seeing it. You can’t undo this.`} />
          <Button label={chat.removeFailed ? 'Try again' : 'Delete'} disabled={chat.busy}
            press={() => void chat.remove(target.id)} />
        </>}
        <Button label={target ? 'Keep it' : 'Close'} disabled={chat.busy} press={() => chat.setConfirming(undefined)} />
      </Sheet> : null}
    </>}
  </View>;
}

const styles = StyleSheet.create({
  panel: { padding: 16, borderRadius: 18, backgroundColor: '#f7f8fb', gap: 12 },
  heading: { color: '#17192f', fontSize: 24, fontWeight: '700' },
  error: { color: '#8d2922' },
  count: { color: '#62594d', fontSize: 13 },
  typing: { color: '#62594d', fontSize: 13, minHeight: 18 },
  thread: { maxHeight: 420 },
  messages: { gap: 10 },
  message: { alignSelf: 'flex-start', maxWidth: '85%', padding: 12, borderRadius: 14, backgroundColor: '#ffffff' },
  mine: { alignSelf: 'flex-end', backgroundColor: '#e1eadf' },
  author: { color: '#2348d6', fontSize: 13, fontWeight: '600' },
  body: { color: '#17192f', fontSize: 16, marginTop: 4 },
  remove: { color: '#62594d', fontSize: 13, paddingVertical: 10, textDecorationLine: 'underline' },
  report: { minHeight: 44, paddingVertical: 14 },
  dimmed: { opacity: 0.5 },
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
