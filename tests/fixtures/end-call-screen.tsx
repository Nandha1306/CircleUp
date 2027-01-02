import React from 'react';
import { createRoot } from 'react-dom/client';
import { Calls } from '../../packages/calls-ui/Calls';
import type { Call, CallApi, RoomFactory } from '../../packages/calls-ui/model';

const live: Call = {
  id: 'c1',
  mode: 'audio',
  status: 'active',
  expiresAt: '2090-01-01T00:00:00Z',
  startedBy: 'me',
  ringsUntil: '2000-01-01T00:00:00Z',
  response: 'none',
  declinedCount: 0,
};

/** The test reads how often the call was ended and can make ending fail once. */
const state = window as unknown as { ended: number; failEnd?: boolean };
state.ended = 0;

let current: Call | undefined;

// Created once: new objects on each render would start the call screen again.
const api: CallApi = {
  active: async () => current,
  start: async () => (current = live),
  join: async () => ({ signalingUrl: 'ws://test', token: 'token', expiresAt: '' }),
  decline: async () => {},
  leave: async () => {},
  end: async () => {
    state.ended++;

    if (state.failEnd) {
      state.failEnd = false;
      throw new Error('offline');
    }

    current = undefined;
  },
};

const createRoom: RoomFactory = async () => ({
  connect: async () => {},
  setMicrophone: async () => {},
  setCamera: async () => {},
  participants: () => [],
  canPlayAudio: () => true,
  startAudio: async () => {},
  disconnect: async () => {},
});

createRoot(document.getElementById('root')!).render(
  <Calls api={api} createRoom={createRoom} members={[]} selfId="me" version={1} />,
);
