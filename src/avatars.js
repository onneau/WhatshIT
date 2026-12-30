import { httpError } from './http.js';
import { t } from './i18n.js';

// Profile pictures. Three kinds, kept in users.avatar:
//   (empty)            a coloured circle with the first letter of the name, the colour comes from the name (the website draws it)
//   icon:<name>:<0-5>  one of our own icons (the website draws them, see ICONS in public/app.js) on one of six colours
//   img:<number>       a picture that someone uploaded (or a poster that they chose, see fetchPoster); the bytes are in user_avatars, the number
//                      changes with every change
// An upload is only a png, jpeg or webp of at most 200 kB and 1024 x 1024 pixels (the website shrinks it to 256 x 256 first). We do not
// recode it, so we check carefully that it is what it says it is, and it is always served as an image with its own content type.

const AVATAR_ICONS = [
  'star', 'moon', 'sun', 'heart', 'bolt', 'leaf', 'cloud', 'flame', 'mountain', 'wave',
  'clapper', 'ticket', 'cat', 'owl', 'fish', 'rocket', 'planet', 'headphones', 'tv', 'crown',
];
const AVATAR_COLORS = 6;
const AVATAR_MAX_BYTES = 200 * 1024;
const AVATAR_MAX_PIXELS = 1024;

// What an image file really is, by its first bytes: 'png', 'jpg', 'webp', 'ico' or null. Never svg: that can hold scripts.
export function imageType(buf) {
  if (buf.length < 16) return null;
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return buf.readUInt32BE(0) === 0x00000100 ? 'ico' : null;
}

// Reads a body to the end, but never more than max bytes (whoever answers with something huge is not followed to the end).
export async function readAtMost(body, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    if (size > max) throw new Error('too large'); // i18n-ignore: never shown
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// The type and the size in pixels, read from the file itself. null = not a (valid) png, jpeg or webp.
function imageInfo(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 30) return null;
  const type = imageType(buf);
  // PNG: the signature, then the IHDR chunk with the size.
  if (type === 'png') {
    if (buf.subarray(12, 16).toString('latin1') !== 'IHDR') return null;
    return { mime: 'image/png', w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  // JPEG: walk along the segments until the one with the size (start of frame).
  if (type === 'jpg') {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) return null;
      const marker = buf[i + 1];
      if (marker === 0xff) { i++; continue; } // padding
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) { i += 2; continue; } // markers without content
      const len = buf.readUInt16BE(i + 2);
      if (len < 2) return null;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { mime: 'image/jpeg', w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
      }
      i += 2 + len;
    }
    return null;
  }
  // WebP: RIFF container; lossy (VP8), lossless (VP8L) or extended (VP8X).
  if (type === 'webp') {
    const kind = buf.subarray(12, 16).toString('latin1');
    if (kind === 'VP8 ') {
      if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
      return { mime: 'image/webp', w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
    }
    if (kind === 'VP8L') {
      if (buf[20] !== 0x2f) return null;
      const b = buf.subarray(21, 25);
      return { mime: 'image/webp', w: 1 + (b[0] | ((b[1] & 0x3f) << 8)), h: 1 + ((b[1] >> 6) | (b[2] << 2) | ((b[3] & 0x0f) << 10)) };
    }
    if (kind === 'VP8X') return { mime: 'image/webp', w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
  }
  return null;
}

// A poster of a film or series as a profile picture. The person chooses a poster in the website (from trending, popular titles or a search);
// the server fetches that one picture from the TMDB picture server, once, and keeps it like an upload (so it also shows on the login screen
// and on a TV, and no visitor's browser has to ask a third party for it). Only the file name of the poster comes from the person: the address
// is the picture server from the settings plus a fixed size and that name, and the name may only be letters, digits, - and _.
const POSTER_NAME = /^\/[A-Za-z0-9_-]{4,64}\.(?:jpg|png|webp)$/;
const POSTER_SIZE = 'w185';

export async function fetchPoster(imageBase, name) {
  const file = String(name || '');
  if (!POSTER_NAME.test(file)) throw httpError(400, t('That is not a poster of TMDB'));
  let res;
  try {
    res = await fetch(`${String(imageBase).replace(/\/+$/, '')}/${POSTER_SIZE}${file}`, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
  } catch {
    throw httpError(502, t('The poster could not be fetched. Try again later.'));
  }
  if (!res.ok) throw httpError(502, t('The poster could not be fetched. Try again later.'));
  return readAtMost(res.body, AVATAR_MAX_BYTES).catch(() => { throw httpError(502, t('The poster could not be fetched. Try again later.')); });
}

// What someone sends to change their picture -> { avatar, image } (image = { mime, data } for an upload, null otherwise).
export function parseAvatar(body) {
  const kind = body?.kind;
  if (kind === 'default') return { avatar: null, image: null };
  if (kind === 'icon') {
    const icon = String(body.icon || '');
    const color = Number(body.color);
    if (!AVATAR_ICONS.includes(icon)) throw httpError(400, t('Unknown icon'));
    if (!Number.isInteger(color) || color < 0 || color >= AVATAR_COLORS) throw httpError(400, t('Unknown colour'));
    return { avatar: `icon:${icon}:${color}`, image: null };
  }
  if (kind === 'image') {
    if (typeof body.data !== 'string' || !/^[A-Za-z0-9+/=\s]+$/.test(body.data)) throw httpError(400, t('The file could not be read'));
    const buf = Buffer.from(body.data, 'base64');
    if (!buf.length) throw httpError(400, t('The file is empty'));
    if (buf.length > AVATAR_MAX_BYTES) throw httpError(413, t('The picture is too large (at most {v1} kB)', { v1: AVATAR_MAX_BYTES / 1024 }));
    const info = imageInfo(buf);
    if (!info) throw httpError(400, t('Choose a png, jpeg or webp picture'));
    if (!(info.w >= 1 && info.h >= 1) || info.w > AVATAR_MAX_PIXELS || info.h > AVATAR_MAX_PIXELS) {
      throw httpError(400, t('The picture is too large (at most {v1} pixels)', { v1: AVATAR_MAX_PIXELS }));
    }
    return { avatar: null, image: { mime: info.mime, data: buf } };
  }
  throw httpError(400, t('Choose a picture, an icon or the standard picture'));
}
