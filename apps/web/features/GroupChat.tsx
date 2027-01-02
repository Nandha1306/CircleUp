import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Dialog, StateView } from '../../../packages/browser/ui';
import { maxMessageLength, useChat, type ChatProps } from '../../../packages/chat-ui/useChat';
import { ChatPhoto, PhotoDraft } from './ChatPhoto';
import './group-chat.css';
import { useChatShown } from './useChatShown';
import { useMessageReport } from '../../../packages/chat-ui/useMessageReport';

/** A new random key per message, so a retried send is not posted twice. */
const makeKey = () => crypto.randomUUID();

/** Web chat of one circle. */
export function GroupChat(props: ChatProps) {
  const chat = useChat(props, makeKey, useChatShown);
  const report = useMessageReport(props, makeKey);
  const thread = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [photoOpen, setPhotoOpen] = useState(false);
  const sentPhoto = useRef(false);
  const newest = chat.messages?.at(-1)?.id;
  const target = chat.messages?.find(message => message.id === chat.confirming);
  const threadShown = !chat.denied && !chat.chatDisabled;

  useEffect(() => {
    if (chat.photo.chosen) sentPhoto.current = true;
    else if (sentPhoto.current) { sentPhoto.current = false; setPhotoOpen(false); }
  }, [chat.photo.chosen]);

  // Follow the conversation only when a new message arrives, not when older ones are loaded on top.
  useLayoutEffect(() => {
    thread.current?.scrollTo({ top: thread.current.scrollHeight });
  }, [newest]);

  // The chat tab stays mounted while hidden, so messages can arrive in a thread with no height,
  // where scrolling does nothing. Scroll when it appears, but not on other size changes: the
  // member may be reading older messages.
  useLayoutEffect(() => {
    const element = thread.current;
    if (!element || typeof ResizeObserver === 'undefined') return;

    let hidden = element.clientHeight === 0;
    const observer = new ResizeObserver(() => {
      if (hidden && element.clientHeight > 0) element.scrollTo({ top: element.scrollHeight });
      hidden = element.clientHeight === 0;
    });

    observer.observe(element);
    return () => observer.disconnect();
  }, [threadShown]);

  return <section className="circle-chat" aria-label={props.groupName + ' chat'}>
    <div className="cc-heading"><h2>Chat</h2>{threadShown && <button type="button" onClick={() => setPhotoOpen(true)}>Send a photo</button>}</div>
    {chat.chatDisabled ? <StateView
      state="error"
      title="Chat is turned off"
      text={chat.error}
      action="Try again"
      onAction={chat.retry}
    /> : chat.removed ? <StateView state="removed" text={`You left ${props.groupName} or the owner removed you.`} />
      : chat.error && !chat.denied && !chat.messages
        ? <StateView state="error" title="We couldn’t load the chat" onAction={chat.retry} />
        : chat.error && <p role="alert">{chat.error}</p>}
    {threadShown && <>
      {/* Focusable, so a keyboard can scroll it. */}
      <div ref={thread} className="cc-thread" role="log" aria-label="Messages" tabIndex={0}>
        {chat.hasOlder && <button type="button" className="cc-quiet" disabled={chat.busy} onClick={() => void chat.older()}>
          Older messages
        </button>}
        {!chat.messages && !chat.error && <StateView state="loading" title="Loading messages" />}
        {chat.messages?.length === 0 && <StateView
          state="empty"
          title="No messages yet"
          text={`Say hello. Everyone in ${props.groupName} will see it.`}
          action="Write a message"
          onAction={() => input.current?.focus()}
        />}
        {chat.messages?.map(message => <article key={message.id} className={message.mine ? 'cc-mine' : undefined}>
          <header>
            <strong>{message.author}</strong> <time dateTime={message.createdAt}>{message.time}</time>
          </header>
          {message.photoId && <ChatPhoto
            client={chat.photo.client}
            groupId={props.groupId}
            photoId={message.photoId}
            author={message.author}
          />}
          {message.body && <p>{message.body}</p>}
          {message.seenBy ? <small>Seen by {message.seenBy}</small> : null}
          {!message.mine && <button type="button" className="cc-quiet" disabled={report.busy}
            aria-label={`Report message from ${message.author}`} onClick={() => report.choose(message.id)}>Report</button>}
          {message.canDelete && <button
            type="button"
            className="cc-quiet"
            disabled={chat.busy}
            aria-label={message.body
              ? `Delete message from ${message.author}: ${message.body.slice(0, 40)}`
              : `Delete photo from ${message.author}`}
            onClick={() => chat.setConfirming(message.id)}
          >
            Delete
          </button>}
        </article>)}
      </div>
      {report.target && <Dialog title="Report message" onClose={() => { if (!report.busy) report.choose(); }}>
        <div className="cc-report">
          {report.message && <p role="status">{report.message}</p>}
          <label>Reason for reporting<textarea maxLength={1000} value={report.reason}
            disabled={report.busy} onChange={event => report.edit(event.target.value)} /></label>
          <button type="button" disabled={report.busy || !report.reason.trim()} onClick={() => void report.send()}>Send report</button>
          <button type="button" disabled={report.busy} onClick={() => report.choose()}>Cancel</button>
        </div>
      </Dialog>}
      {/* Always present, so the page does not jump and a screen reader hears the change. */}
      <p className="cc-typing" aria-live="polite">{chat.typingText}</p>
      {report.message && <p role="status">{report.message}</p>}
      <form
        onSubmit={event => {
          event.preventDefault();
          void chat.send();
        }}
      >
        <label>
          Message
          <textarea
            ref={input}
            rows={2}
            maxLength={maxMessageLength}
            value={chat.draft}
            onChange={event => chat.setDraft(event.target.value)}
            onKeyDown={event => {
              // Enter sends and Shift+Enter starts a new line; while composing, Enter only picks a word.
              if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              void chat.send();
            }}
          />
        </label>
        <button type="submit" disabled={chat.busy || (!chat.draft.trim() && !chat.photo.chosen)}>Send</button>
      </form>
      {photoOpen && <Dialog title="Send a photo" onClose={() => { if (!chat.busy) setPhotoOpen(false); }}>
        <div className="cc-report"><PhotoDraft photo={chat.photo} />
          <label>Caption<textarea maxLength={maxMessageLength} value={chat.draft} disabled={chat.busy}
            onChange={event => chat.setDraft(event.target.value)} /></label>
          {chat.error && <p role="alert">{chat.error}</p>}
          <button type="button" disabled={chat.busy || !chat.photo.chosen} onClick={() => void chat.send()}>Send photo</button>
          <button type="button" disabled={chat.busy} onClick={() => setPhotoOpen(false)}>Close</button>
        </div>
      </Dialog>}
      <small className={chat.draft.length >= maxMessageLength ? 'cc-problem' : undefined}>
        {chat.draft.length.toLocaleString('en-US')} of {maxMessageLength.toLocaleString('en-US')}
      </small>
      {chat.confirming && chat.messages && <Dialog
        title={!target ? 'This message is already gone'
          : chat.removeFailed ? 'We couldn’t delete the message'
            : target.body ? 'Delete this message?' : 'Delete this photo?'}
        onClose={() => chat.setConfirming(undefined)}
      >
        {!target ? <p>Someone deleted it before you did.</p> : <>
          {target.body && <blockquote>{target.body}</blockquote>}
          {target.photoId && <p>The photo stays in the circle’s album.</p>}
          <p role="status">{chat.busy ? 'Deleting the message…'
            : chat.removeFailed ? 'Check your connection. Nothing you did is lost.'
              : `Everyone in ${props.groupName} will stop seeing it. You can’t undo this.`}</p>
          <button type="button" disabled={chat.busy} onClick={() => void chat.remove(target.id)}>
            {chat.removeFailed ? 'Try again' : 'Delete'}
          </button>
        </>}
        <button type="button" disabled={chat.busy} onClick={() => chat.setConfirming(undefined)}>
          {target ? 'Keep it' : 'Close'}
        </button>
      </Dialog>}
    </>}
  </section>;
}
