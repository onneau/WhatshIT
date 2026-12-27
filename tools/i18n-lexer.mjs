// A small lexer for JavaScript: enough to tell strings, comments and regex literals apart. Returns the strings with their line, their place
// in the file (start and end, with the quotation marks), and whether they are directly an argument of t()/tn()/tk(). Used by the
// translation scanner (tools/i18n-scan.mjs).
const KEYWORD_BEFORE_REGEX = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw', 'new', 'else', 'do']);
const MARKERS = new Set(['t', 'tn', 'tk']);

export function scan(src, baseLine = 1, found = [], baseOffset = 0) {
  const parens = []; // per parenthesis: { marked: parentheses of t()/tn()/tk(), braces: depth of {} and [] inside it }
  const top = () => parens[parens.length - 1];
  // A string is a key if it is itself an argument of t()/tn()/tk(), not if it is somewhere in the parameters.
  const isKey = (end) => {
    const f = top();
    if (!f || !f.marked || f.braces !== 0 || !['(', ',', '?', ':'].includes(prev)) return false;
    let j = end;
    while (j < src.length && /\s/.test(src[j])) j++;
    return [',', ')', ':'].includes(src[j]);
  };
  let line = 1;
  let prev = ''; // previous meaningful token
  let prev2 = '';
  const note = (tok) => { prev2 = prev; prev = tok; };
  const lineAt = (i) => baseLine - 1 + src.slice(0, i).split('\n').length;
  let i = 0;
  const readQuoted = (q) => {
    let s = '';
    i++;
    while (i < src.length && src[i] !== q) {
      if (src[i] === '\\') {
        const n = src[i + 1];
        s += n === 'n' ? '\n' : n === 't' ? '\t' : n;
        i += 2;
      } else s += src[i++];
    }
    i++;
    return s;
  };
  const readTemplate = (silent = false) => {
    // gives the fixed pieces; the code in ${...} is read separately (so that t('...') in it counts too)
    const chunks = [];
    let cur = '';
    let dynamic = false;
    i++;
    while (i < src.length && src[i] !== '`') {
      if (src[i] === '\\') {
        cur += src[i + 1];
        i += 2;
      } else if (src[i] === '$' && src[i + 1] === '{') {
        dynamic = true;
        chunks.push(cur);
        cur = '';
        i += 2;
        const exprStart = i;
        let depth = 1;
        while (i < src.length && depth > 0) {
          const c = src[i];
          if (c === '{') depth++;
          else if (c === '}') depth--;
          else if (c === '`') { readTemplate(true); continue; }
          else if (c === "'" || c === '"') { readQuoted(c); continue; }
          i++;
        }
        if (!silent) scan(src.slice(exprStart, i - 1), lineAt(exprStart), found, baseOffset + exprStart);
      } else cur += src[i++];
    }
    i++;
    chunks.push(cur);
    return { chunks, dynamic };
  };
  while (i < src.length) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2); i = i < 0 ? src.length : i + 2; continue; }
    if (c === "'" || c === '"') {
      const start = i;
      const value = readQuoted(c);
      found.push({ value, line: lineAt(start), marked: isKey(i), dynamic: false, start: baseOffset + start, end: baseOffset + i, quote: c });
      note('str');
      continue;
    }
    if (c === '`') {
      const start = i;
      const { chunks, dynamic } = readTemplate();
      found.push({ value: chunks.join('{}'), chunks, line: lineAt(start), marked: isKey(i), dynamic, start: baseOffset + start, end: baseOffset + i, quote: '`' });
      note('str');
      continue;
    }
    if (c === '/' && (prev === '' || /^[(,=:[!&|?{};+\-*%<>~^]$/.test(prev) || KEYWORD_BEFORE_REGEX.has(prev))) {
      // regex-literal
      i++;
      let cls = false;
      while (i < src.length && (src[i] !== '/' || cls)) {
        if (src[i] === '\\') i++;
        else if (src[i] === '[') cls = true;
        else if (src[i] === ']') cls = false;
        i++;
      }
      i++;
      while (/[a-z]/.test(src[i] || '')) i++;
      note('re');
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i;
      while (j < src.length && /[\w$]/.test(src[j])) j++;
      const word = src.slice(i, j);
      i = j;
      note(word);
      continue;
    }
    if (c === '(') { parens.push({ marked: MARKERS.has(prev) && prev2 !== '.' && prev2 !== 'function', braces: 0 }); note('('); i++; continue; }
    if ((c === '{' || c === '[') && top()) top().braces++;
    if ((c === '}' || c === ']') && top()) top().braces--;
    if (c === ')') { parens.pop(); note(')'); i++; continue; }
    if (!/\s/.test(c)) note(c);
    i++;
  }
  return found;
}

