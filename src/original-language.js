import { cached, fetchJson } from './http.js';

export function createOriginalLanguageResolver(apiKey, fetcher = fetch) {
  const resolve = cached(async (type, idField, titleId) => {
    const imdb = idField === 'imdb_id' && /^tt\d{7,12}$/.test(titleId);
    const tmdb = idField === 'tmdb_id' && /^\d{1,10}$/.test(titleId);
    if ((!imdb && !tmdb) || !['movie', 'series'].includes(type)) return null;

    const kind = type === 'movie' ? 'movie' : 'tv';
    const url = new URL(imdb ? '/3/find/' + titleId : '/3/' + kind + '/' + titleId,
      'https://api.themoviedb.org');
    url.searchParams.set('api_key', apiKey);
    if (imdb) url.searchParams.set('external_source', 'imdb_id');
    const result = await fetchJson(url, fetcher, { timeout: 1800 });
    const matches = result?.[kind + '_results'];
    const hit = imdb ? (matches?.length === 1 ? matches[0] : null) : result;
    return /^[a-z]{2}$/.test(hit?.original_language) ? hit.original_language : null;
  }, {
    ttl: 24 * 60 * 60_000, capacity: 1000,
    shouldCache: (result) => result !== null
  });
  return ({ type, idField, titleId }) =>
    resolve(type + ':' + idField + ':' + titleId, type, idField, titleId).catch(() => null);
}
