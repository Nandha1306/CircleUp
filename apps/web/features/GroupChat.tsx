import React, { useLayoutEffect, useRef } from 'react';
import { maxMessageLength, useChat, type ChatProps } from '../../../packages/chat-ui/useChat';
import './group-chat.css';

/** A new random key per message, so a retried send is not posted twice. */
const makeKey = () => crypto.randomUUID();

/** Web chat of one circle. */
export function GroupChat(props: ChatProps) {
  const chat = useChat(props, makeKey);
  const thread = useRef<HTMLDivElement>(null);
  const newest = chat.messages?.at(-1)?.id;

  // Follow the conversation only when a new message arrives, not when older ones are loaded on top.
  useLayoutEffect(() => {
    thread.current?.scrollTo({ top: thread.current.scrollHeight });
  }, [newest]);

  return <section className="circle-chat" aria-label={props.groupName + ' chat'}>
    <h2>Chat</h2>
    {chat.error && <p role="alert">
      {chat.error}{' '}
      {!chat.denied && !chat.messages && <button type="button" onClick={chat.retry}>Try again</button>}
    </p>}
    {!chat.denied && !chat.chatDisabled && <>
      {/* Focusable, so a keyboard can scroll it. */}
      <div ref={thread} className="cc-thread" role="log" aria-label="Messages" tabIndex={0}>
        {chat.hasOlder && <button type="button" className="cc-quiet" disabled={chat.busy} onClick={() => void chat.older()}>
          Older messages
        </button>}
        {!chat.messages && !chat.error && <p>Loading messages…</p>}
        {chat.messages?.length === 0 && <p>No messages yet. Say hello!</p>}
        {chat.messages?.map(message => <article key={message.id} className={message.mine ? 'cc-mine' : undefined}>
          <header>
            <strong>{message.author}</strong> <time dateTime={message.createdAt}>{message.time}</time>
          </header>
          <p>{message.body}</p>
          {message.canDelete && (chat.confirming === message.id ? <div role="group" aria-label="Delete for everyone?">
            Delete for everyone?{' '}
            <button type="button" className="cc-quiet" disabled={chat.busy} onClick={() => void chat.remove(message.id)}>
              Yes, delete
            </button>
            <button type="button" className="cc-quiet" onClick={() => chat.setConfirming(undefined)}>Keep</button>
          </div> : <button
            type="button"
            className="cc-quiet"
            disabled={chat.busy}
            aria-label={`Delete message from ${message.author}: ${message.body.slice(0, 40)}`}
            onClick={() => chat.setConfirming(message.id)}
          >
            Delete
          </button>)}
        </article>)}
      </div>
      <form
        onSubmit={event => {
          event.preventDefault();
          void chat.send();
        }}
      >
        <label>
          Message
          <textarea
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
        <button type="submit" disabled={chat.busy || !chat.draft.trim()}>Send</button>
      </form>
    </>}
  </section>;
}
