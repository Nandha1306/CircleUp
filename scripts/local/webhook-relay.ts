import { createServer } from 'node:http';
import { request } from 'node:https';

/** Local only: pass LiveKit's messages to the gateway, whose test certificate LiveKit does not trust. */
export function webhookRelay(port: number, origin: () => string, ca: Buffer) {
  const server = createServer((incoming, outgoing) => {
    const forward = request(origin() + '/v1/calls/livekit/webhook', {
      method: 'POST',
      ca,
      headers: {
        authorization: incoming.headers.authorization ?? '',
        'content-type': incoming.headers['content-type'] ?? '',
      },
    }, response => {
      outgoing.statusCode = response.statusCode ?? 502;
      response.pipe(outgoing);
    });
    // 502 makes LiveKit send the message again.
    forward.on('error', () => { outgoing.statusCode = 502; outgoing.end(); });
    incoming.pipe(forward);
  });

  server.listen(port, '127.0.0.1');
  return { close: () => { server.closeAllConnections(); server.close(); } };
}
