import type { FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import { sessionClient } from '../services/identity/src/sessions/transport';

const request = (origin: string) => ({ headers: { origin, 'x-circleup-client': 'web' }, cookies: {} }) as unknown as FastifyRequest;

describe('explicit Identity browser origins', () => {
  it('allows the configured admin origin alongside the member origin', () => {
    expect(sessionClient(request('https://localhost:5174'), 'https://localhost:5173', 'https://localhost:5174')).toBe('web');
    expect(sessionClient(request('https://localhost:5173'), 'https://localhost:5173', 'https://localhost:5174')).toBe('web');
  });
  it('denies an unconfigured admin origin and a hostname lookalike', () => {
    expect(() => sessionClient(request('https://localhost:5174'), 'https://localhost:5173')).toThrow();
    expect(() => sessionClient(request('https://localhost.attacker.test:5174'), 'https://localhost:5173', 'https://localhost:5174')).toThrow();
  });
});
