import { http } from './http.js';
import { t } from './i18n.js';

// Turns a Sonarr/Radarr error into a readable message.
function friendly(e) {
  const d = e.data;
  let msg = e.message;
  if (Array.isArray(d) && d.length) msg = d.map((x) => x.errorMessage || x.message).filter(Boolean).join(' ') || msg;
  else if (d && typeof d === 'object' && (d.message || d.error)) msg = d.message || d.error;
  const err = new Error(msg);
  err.status = e.status === 400 && /already|bestaat/i.test(msg) ? 409 : e.status === 401 ? 502 : e.status || 502;
  if (e.status === 401) err.message = t('API key refused (401). Check the key under Settings.');
  return err;
}

export function createArr({ cfg }) {
  const client = (conf) => (path, opts = {}) =>
    http(`${conf.url}/api/v3${path}`, { ...opts, headers: { 'X-Api-Key': conf.apiKey }, timeout: 30000 });
  const radarr = client(cfg.radarr);
  const sonarr = client(cfg.sonarr);

  async function defaults(call, conf, what) {
    let profile = conf.qualityProfileId;
    let root = conf.rootFolder;
    if (!profile) {
      const profiles = await call('/qualityprofile');
      if (!profiles?.length) throw new Error(t('{what}: no quality profile found', { what }));
      profile = profiles[0].id;
    }
    if (!root) {
      const roots = await call('/rootfolder');
      if (!roots?.length) throw new Error(t('{what}: no root folder found', { what }));
      root = roots[0].path;
    }
    return { profile, root };
  }

  return {
    // Version, quality profiles and root folders of Radarr or Sonarr. Used to test the connection.
    async info(which) {
      const call = which === 'radarr' ? radarr : sonarr;
      const status = await call('/system/status');
      const [profiles, roots] = await Promise.all([call('/qualityprofile'), call('/rootfolder')]);
      return {
        version: status?.version || null,
        profiles: (profiles || []).map((p) => ({ id: p.id, name: p.name })),
        roots: (roots || []).map((r) => r.path),
      };
    },

    async listMovies() {
      const movies = await radarr('/movie');
      return movies
        .filter((m) => m.tmdbId)
        .map((m) => ({ tmdb: m.tmdbId, id: m.id, monitored: !!m.monitored, hasFile: !!m.hasFile, path: m.path || null, title: m.title || null, year: m.year || null }));
    },

    async listSeries() {
      const series = await sonarr('/series');
      return series.map((s) => ({
        tmdb: s.tmdbId || null,
        tvdb: s.tvdbId || null,
        id: s.id,
        monitored: !!s.monitored,
        files: s.statistics?.episodeFileCount || 0,
        episodes: s.statistics?.episodeCount || 0,
        path: s.path || null,
        title: s.title || null,
        year: s.year || null,
      }));
    },

    // Has Radarr or Sonarr search again for something it already follows.
    async searchAgain(type, id) {
      try {
        if (type === 'movie') await radarr('/command', { method: 'POST', body: { name: 'MoviesSearch', movieIds: [id] } });
        else await sonarr('/command', { method: 'POST', body: { name: 'SeriesSearch', seriesId: id } });
      } catch (e) {
        throw friendly(e);
      }
    },

    async addMovie({ tmdbId, title, year }) {
      try {
        const { profile, root } = await defaults(radarr, cfg.radarr, 'Radarr');
        let found = null;
        try {
          found = await radarr(`/movie/lookup/tmdb?tmdbId=${tmdbId}`);
        } catch {
          /* without a lookup I fall back to a minimal request */
        }
        const { id: _ignored, ...rest } = found || {};
        const created = await radarr('/movie', {
          method: 'POST',
          body: {
            title,
            year,
            ...rest,
            tmdbId,
            qualityProfileId: profile,
            rootFolderPath: root,
            monitored: true,
            minimumAvailability: 'released',
            addOptions: { searchForMovie: true },
          },
        });
        return { id: created?.id ?? null };
      } catch (e) {
        throw friendly(e);
      }
    },

    async addSeries({ tvdbId, tmdbId, title }) {
      try {
        const { profile, root } = await defaults(sonarr, cfg.sonarr, 'Sonarr');
        let found = null;
        try {
          const r = await sonarr(`/series/lookup?term=${encodeURIComponent(`tvdb:${tvdbId}`)}`);
          found = Array.isArray(r) ? r[0] : null;
        } catch {
          /* see above */
        }
        // Sonarr v3 asks for a language profile; v4 no longer has them.
        let languageProfileId;
        try {
          const langs = await sonarr('/languageprofile');
          if (Array.isArray(langs) && langs.length) languageProfileId = langs[0].id;
        } catch {
          /* v4: no language profiles */
        }
        const { id: _ignored, ...rest } = found || {};
        const created = await sonarr('/series', {
          method: 'POST',
          body: {
            title,
            ...rest,
            tvdbId,
            tmdbId,
            qualityProfileId: profile,
            ...(languageProfileId ? { languageProfileId } : {}),
            rootFolderPath: root,
            monitored: true,
            seasonFolder: true,
            addOptions: { monitor: 'all', searchForMissingEpisodes: true, searchForCutoffUnmetEpisodes: false },
          },
        });
        return { id: created?.id ?? null };
      } catch (e) {
        throw friendly(e);
      }
    },
  };
}
