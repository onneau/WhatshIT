// Reads a top-level JSON list ([ {...}, {...} ]) piece by piece and passes on each element separately. That way a list of tens of thousands
// of titles never has to sit in memory all at once as text and as an object. Only elements that are an object or a list are passed on;
// loose numbers and text in the list are skipped.

import { t } from './i18n.js';

const MAX_ITEM = 2 * 1024 * 1024; // a single element is never this big; this way a broken or malicious server does not keep us busy

export function arrayReader(onItem, { maxItem = MAX_ITEM } = {}) {
  let started = false;
  let finished = false;
  let depth = 0; // depth within the list: 1 = directly in the list
  let inString = false;
  let escaped = false;
  let cur = null; // the start of an element that runs over several pieces

  const fail = (message) => Object.assign(new Error(message), { friendly: true, status: 502 });

  function push(text) {
    if (finished) return true;
    let from = cur === null ? -1 : 0; // where the element starts in this piece
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (inString) {
        if (escaped) escaped = false;
        else if (c === 92) escaped = true; // \
        else if (c === 34) inString = false; // "
        continue;
      }
      if (!started) {
        if (c === 32 || c === 9 || c === 10 || c === 13 || c === 0xfeff) continue;
        if (c !== 91) throw fail(t('unexpected response')); // not a list
        started = true;
        depth = 1;
        continue;
      }
      if (c === 34) {
        inString = true;
      } else if (c === 123 || c === 91) {
        // { of [
        depth++;
        if (depth === 2) {
          from = i;
          cur = '';
        }
      } else if (c === 125 || c === 93) {
        // } of ]
        depth--;
        if (depth === 1 && from >= 0) {
          const piece = cur + text.slice(from, i + 1);
          cur = null;
          from = -1;
          let item;
          try {
            item = JSON.parse(piece);
          } catch {
            throw fail(t('unexpected response'));
          }
          if (onItem(item) === false) {
            finished = true;
            return false;
          }
        } else if (depth === 0) {
          finished = true;
          return true;
        }
      }
    }
    if (from >= 0) {
      cur += text.slice(from);
      if (cur.length > maxItem) throw fail(t('unexpected response'));
    }
    return true;
  }

  return {
    push,
    // Has everything been read? A list that stops halfway has been cut off and must not pass for complete.
    complete: () => finished || false,
    started: () => started,
  };
}
