import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import brand from './brand.js';

// The Android app can update itself through your own server. The build step on GitHub puts the newest APK in the dist/ folder (the app's
// .apk with its .json next to it), and the normal server update brings it along. Here we read what is in there. We only release the APK if
// the details are right: a half-copied file, or a file that does not match its description, is not offered.

const MAX_APK = 150 * 1024 * 1024;

export function createAppDist({ dir }) {
  const apk = path.join(dir, `${brand.name}.apk`);
  const metaFile = path.join(dir, `${brand.name}.json`);
  let cached = null;

  // { version_code, version_name, size, sha256 } or null if there is nothing (valid) there.
  function info() {
    let st;
    let raw;
    try {
      st = fs.statSync(apk);
      raw = fs.readFileSync(metaFile, 'utf8');
    } catch {
      return null;
    }
    if (!st.isFile() || st.size <= 0 || st.size > MAX_APK || raw.length > 4096) return null;
    const key = `${st.size}:${st.mtimeMs}:${raw}`;
    if (cached?.key === key) return cached.info;
    let out = null;
    try {
      const m = JSON.parse(raw);
      const okMeta =
        Number.isInteger(m.versionCode) && m.versionCode > 0 && m.versionCode < 2 ** 31 &&
        typeof m.versionName === 'string' && /^[0-9A-Za-z.+_-]{1,40}$/.test(m.versionName) &&
        typeof m.sha256 === 'string' && /^[0-9a-f]{64}$/.test(m.sha256) &&
        m.size === st.size;
      if (okMeta && crypto.createHash('sha256').update(fs.readFileSync(apk)).digest('hex') === m.sha256) {
        out = { version_code: m.versionCode, version_name: m.versionName, size: st.size, sha256: m.sha256 };
      }
    } catch {
      out = null;
    }
    cached = { key, info: out };
    return out;
  }

  // Opens the file for sending. The size comes from the opened file itself: if it is replaced in the meantime, we report that instead of
  // sending a cut-off file.
  async function open() {
    const want = info();
    if (!want) return null;
    const fh = await fs.promises.open(apk, 'r');
    const st = await fh.stat();
    if (st.size !== want.size) {
      await fh.close();
      return null;
    }
    return { fh, info: want };
  }

  return { info, open };
}
