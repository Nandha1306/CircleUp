import React, { useEffect, useRef, useState, type ComponentRef } from 'react';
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
  const [photoOpen, setPhotoOpen] = useState(false);
  const sendingPhoto = useRef(false);
  const newest = chat.messages?.at(-1)?.id;
  const target = chat.messages?.find(message => message.id === chat.confirming);

  useEffect(() => {
    if (!sendingPhoto.current || chat.busy) return;
    if (!chat.photo.chosen) setPhotoOpen(false);
    sendingPhoto.current = false;
  }, [chat.busy, chat.photo.chosen]);

  /** Keep the sheet open on failure so the same photo and caption can be retried. */
  function sendPhoto() {
    sendingPhoto.current = true;
    void chat.send();
  }

  return <View style={styles.panel}>
    <Text accessibilityRole="header" style={styles.heading}>Chat</Text>
    {!chat.denied && !chat.chatDisabled && <Button label="Send a photo" disabled={chat.busy} press={() => setPhotoOpen(true)} />}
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
          <Text style={[styles.author, message.mine && styles.light]}>{message.author} · {message.time}</Text>
          {message.photoId ? <ChatPhoto
            client={chat.photo.client}
            groupId={props.groupId}
            photoId={message.photoId}
            author={message.author}
          /> : null}
          {message.body ? <Text style={[styles.body, message.mine && styles.light]}>{message.body}</Text> : null}
          {message.seenBy ? <Text style={[styles.count, message.mine && styles.light]}>Seen by {message.seenBy}</Text> : null}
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
          {message.canDelete && <Text
            accessibilityRole="button"
            accessibilityLabel={message.body
              ? `Delete message from ${message.author}: ${message.body.slice(0, 40)}`
              : `Delete photo from ${message.author}`}
            style={[styles.remove, message.mine && styles.light]}
            onPress={() => chat.setConfirming(message.id)}
          >
            Delete
          </Text>}
        </View>)}
      </ScrollView>
      <Text accessibilityLiveRegion="polite" style={styles.typing}>{chat.typingText}</Text>
      {report.target && <Sheet title="Report message" onClose={() => { if (!report.busy) report.choose(); }}>
        {report.message ? <Line text={report.message} /> : null}
        <Text>Reason for reporting</Text>
        <TextInput accessibilityLabel="Reason for reporting" maxLength={1000} value={report.reason}
          editable={!report.busy} onChangeText={report.edit} style={styles.input} />
        <Button label="Send report" disabled={report.busy || !report.reason.trim()} press={() => void report.send()} />
        <Button label="Cancel report" disabled={report.busy} press={() => report.choose()} />
      </Sheet>}
      {report.message ? <Line text={report.message} /> : null}
      {!photoOpen && <TextInput
        ref={input}
        accessibilityLabel="Message"
        placeholder="Message"
        multiline
        maxLength={maxMessageLength}
        value={chat.draft}
        onChangeText={chat.setDraft}
        style={styles.input}
      />}
      {chat.photo.chosen && !photoOpen && <Text style={styles.count}>Selected photo · {chat.photo.chosen.name}</Text>}
      {!photoOpen && <Text accessibilityLiveRegion="polite" style={chat.photo.problem ? styles.error : styles.count}>
        {chat.photo.problem || chat.photo.status}
      </Text>}
      <Button
        label={chat.photo.chosen ? 'Review photo' : 'Send'}
        disabled={chat.photo.chosen ? false : chat.busy || !chat.draft.trim()}
        press={() => chat.photo.chosen ? setPhotoOpen(true) : void chat.send()}
      />
      {photoOpen && <Sheet title="Send a photo" onClose={() => setPhotoOpen(false)}>
        <PhotoDraft photo={chat.photo} disabled={chat.busy} />
        <Text>Caption</Text>
        <TextInput accessibilityLabel="Photo caption" multiline maxLength={maxMessageLength}
          value={chat.draft} editable={!chat.busy} onChangeText={chat.setDraft} style={styles.input} />
        {chat.error ? <Text accessibilityRole="alert" style={styles.error}>{chat.error}</Text> : null}
        <Button label={chat.photo.problem || chat.error ? 'Retry sending photo' : 'Send photo'}
          disabled={chat.busy || !chat.photo.chosen} press={sendPhoto} />
        <Button label="Close" disabled={false} press={() => setPhotoOpen(false)} />
      </Sheet>}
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
  panel: { padding: 16, borderRadius: 18, backgroundColor: '#ffffff', gap: 12 },
  light: { color: '#ffffff' },
  heading: { color: '#0e1b2d', fontSize: 24, fontWeight: '700' },
  error: { color: '#8d2922' },
  count: { color: '#536078', fontSize: 13 },
  typing: { color: '#536078', fontSize: 13, minHeight: 18 },
  thread: { maxHeight: 420 },
  messages: { gap: 10 },
  message: { alignSelf: 'flex-start', maxWidth: '85%', padding: 12, borderRadius: 14, backgroundColor: '#f5f5f8' },
  mine: { alignSelf: 'flex-end', backgroundColor: '#0e1b2d' },
  author: { color: '#2348d6', fontSize: 13, fontWeight: '600' },
  body: { color: '#0e1b2d', fontSize: 16, marginTop: 4 },
  remove: { color: '#536078', fontSize: 13, paddingVertical: 10, textDecorationLine: 'underline' },
  report: { minHeight: 44, paddingVertical: 14 },
  dimmed: { opacity: 0.5 },
  input: {
    minHeight: 48,
    maxHeight: 140,
    padding: 12,
    borderWidth: 1,
    borderColor: '#a6afbf',
    color: '#0e1b2d',
    borderRadius: 10,
  },
});
