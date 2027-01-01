// A fake Android TV that speaks the "Android TV Remote" protocol, version 2, from the TV's side: pairing with a code, and opening addresses.
// Checked against the Python library androidtvremote2 (the one Home Assistant uses): what that client accepts, a real TV sends.
import crypto from 'node:crypto';
import tls from 'node:tls';
import { field, frame, makeCertificate, parse, secretFor, splitter } from '../src/atvremote.js';

const pem = (raw) => `-----BEGIN CERTIFICATE-----\n${raw.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;

// apps = { package: [starts of addresses it answers to] }; market://launch?id=<package> works for every app that is there.
export async function startFakeTv({ apps = {} } = {}) {
  const me = makeCertificate('atvremote');
  const tv = { code: null, known: new Set(), opened: [], keys: [], front: 'com.google.android.tvlauncher', on: true, tells: true, client: null, pings: 0 };
  const outer = (no, body = Buffer.alloc(0), status = 200) => frame(field(1, 2), field(2, status), field(no, body));
  const listen = (onSocket) => new Promise((resolve) => {
    const s = tls.createServer({ cert: me.cert, key: me.key, requestCert: true, rejectUnauthorized: false }, (sock) => {
      sock.on('error', () => {});
      onSocket(sock, sock.getPeerCertificate(true).raw);
    });
    s.on('tlsClientError', () => {});
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
  const encoding = Buffer.concat([field(1, 3), field(2, 6)]);

  const pair = await listen((sock, cert) => {
    let nonce = null;
    sock.on('data', splitter((m) => {
      if (m[10]) {
        tv.client = String(parse(m[10][0])[2]?.[0] || '');
        sock.write(outer(11, field(1, 'Fake TV')));
      } else if (m[20]) sock.write(outer(20, Buffer.concat([field(2, encoding), field(3, 2)])));
      else if (m[30]) {
        nonce = crypto.randomBytes(2);
        const start = secretFor(pem(cert), me.cert, `00${nonce.toString('hex')}`)[0];
        tv.code = `${start.toString(16).padStart(2, '0')}${nonce.toString('hex')}`.toUpperCase();
        sock.write(outer(31));
      } else if (m[40]) {
        const good = secretFor(pem(cert), me.cert, tv.code).equals(parse(m[40][0])[1][0]);
        tv.code = null;
        if (!good) return void sock.end(frame(field(1, 2), field(2, 402)));
        tv.known.add(cert.toString('hex'));
        sock.write(outer(41, field(1, Buffer.alloc(32))));
      }
    }));
  });

  const remote = await listen((sock, cert) => {
    if (!tv.known.has(cert?.toString('hex'))) return void sock.destroy();
    // One at a time: a message that goes out in two pieces is never cut through by another one.
    let line = Promise.resolve();
    const write = (...parts) => {
      for (const part of parts) line = line.then(() => new Promise((r) => { if (!sock.destroyed) sock.write(part); setTimeout(r, parts.length > 1 ? 20 : 0); }));
    };
    const send = (...f) => write(frame(...f));
    const tell = () => { if (tv.tells) send(field(20, field(1, Buffer.concat([field(1, 7), field(12, tv.front)])))); };
    const started = () => send(field(40, tv.on ? field(1, 1) : Buffer.alloc(0)));
    sock.on('data', splitter((m) => {
      if (m[1]) send(field(2, field(1, 622)));
      else if (m[2]) {
        started();
        tell();
        // Deliberately in two pieces, and a ping: that is how it arrives over a real network too.
        const ping = frame(field(8, Buffer.concat([field(1, 25), field(2, 1)])));
        write(ping.subarray(0, 2), ping.subarray(2));
      } else if (m[9]) tv.pings++;
      else if (m[10]) {
        tv.keys.push(parse(m[10][0])[1][0]);
        if (tv.keys.at(-1) === 26) { tv.on = !tv.on; started(); }
      } else if (m[90]) {
        const uri = String(parse(m[90][0])[1][0]);
        tv.opened.push(uri);
        const app = Object.keys(apps).find((x) => uri === `market://launch?id=${x}` || apps[x].some((start) => uri.startsWith(start)));
        // block(uri) = true: that address only opens the Play Store (as many TVs do since August 2026 for market://launch)
        if (tv.block?.(uri)) tv.front = 'com.android.vending';
        else if (app) tv.front = app;
        setTimeout(tell, 30);
      }
    }));
    send(field(1, Buffer.concat([field(1, 622), field(2, Buffer.concat([field(1, 'SHIELD Android TV'), field(2, 'NVIDIA'), field(3, 1), field(4, '1'), field(5, 'tv'), field(6, '6.7')]))])));
  });
  tv.ports = [pair.address().port, remote.address().port];
  tv.stop = () => { pair.close(); remote.close(); };
  return tv;
}
