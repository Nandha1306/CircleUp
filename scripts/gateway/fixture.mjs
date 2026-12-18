// Transport-only backend for the gateway integration test.
import { createServer } from 'node:https';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

// Match the real service's TLS boundary so APISIX must present a trusted client
// certificate. Echo synthetic requests so tests can inspect where they arrived.
const app = createServer({
  key: readFileSync('/run/tls/key.pem'), cert: readFileSync('/run/tls/cert.pem'),
  ca: readFileSync('/run/tls/ca.pem'), requestCert: true, rejectUnauthorized: true,
}, (req, res) => {
  // Count streamed chunks to verify that proxying preserves the request body.
  let bytes = 0;
  req.on('data', chunk => { bytes += chunk.length; });
  req.on('end', () => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ service: process.env.SERVICE_NAME, path: req.url,
      method: req.method, bytes, headers: req.headers }));
  });
});
// Complete the WebSocket handshake using the protocol's fixed GUID. The single
// unmasked server text frame verifies upgrade and downstream delivery only.
app.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  const message = Buffer.from('gateway-websocket-ok');
  socket.end(Buffer.concat([Buffer.from([0x81, message.length]), message]));
});
// Each test container has the same code and receives a different name and port.
app.listen(Number(process.env.SERVICE_PORT), '0.0.0.0');
