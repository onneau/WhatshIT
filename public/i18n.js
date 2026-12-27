// Translating in the browser, the same as src/i18n.js on the server. The server sets `window.__I18N = {lang, app, dict}` before this file.
// The key is the English text: t('Nothing requested'). Without a translation the English text stays.
(() => {
  'use strict';
  const cfg = window.__I18N || { lang: 'en', app: 'App', dict: {} };
  const dict = cfg.dict || {};
  const fill = (s, p) => s.replace(/\{(\w+)\}/g, (m, k) => (p && Object.hasOwn(p, k) ? String(p[k]) : k === 'app' ? cfg.app : m));
  const t = (key, params) => fill(typeof dict[key] === 'string' ? dict[key] : key, params);
  window.t = t;
  window.tn = (n, one, many, params) => t(n === 1 ? one : many, { n, ...params });
  window.tk = (key) => key; // marks a text for the translator; it is translated later with t()
  // Dates and numbers follow the language.
  const LOCALES = { nl: 'nl-NL', en: 'en-GB' };
  const lang = cfg.lang || 'en';
  const locale = LOCALES[lang] || lang;
  window.i18n = { lang, locale, app: cfg.app, slug: cfg.slug || 'app', wordmark: cfg.wordmark || [cfg.app || 'App', ''] };
  window.fmtNum = (x, o) => Number(x).toLocaleString(locale, o);
})();
