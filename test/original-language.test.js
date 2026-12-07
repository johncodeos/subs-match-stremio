
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createOriginalLanguageResolver } from '../src/original-language.js';
import { parseVideoId } from '../src/match.js';

test('queries typed TMDB or IMDb IDs and shares original language across episodes', async () => {
  const calls = [];
  const resolver = createOriginalLanguageResolver('example', async (url) => {
    assert.equal(url.host, 'api.themoviedb.org');
    calls.push(url.pathname);
    if (url.pathname === '/3/find/tt1111111') {
      assert.equal(url.searchParams.get('external_source'), 'imdb_id');
      return Response.json({ movie_results: [{original_language: 'en'}], tv_results: [{original_language: 'el'}] });
    }
    if (url.pathname === '/3/find/tt2222222') {
      return Response.json({ tv_results: [{original_language: 'el'}, {original_language: 'ko'}] });
    }
    if (url.pathname === '/3/movie/42') return Response.json({ original_language: 'el' });
    return new Response(null, { status: 503 });
  });
  assert.equal(await resolver(parseVideoId('series', 'tt1111111:1:1')), 'el');
  assert.equal(await resolver(parseVideoId('series', 'tt1111111:1:2')), 'el');
  assert.equal(await resolver(parseVideoId('movie', 'tt1111111')), 'en');
  assert.equal(await resolver(parseVideoId('series', 'tt2222222:1:1')), null);
  assert.equal(await resolver(parseVideoId('movie', 'tmdb:42')), 'el');
  assert.equal(await resolver(parseVideoId('series', 'tmdb:42:1:1')), null);
  assert.deepEqual(calls, ['/3/find/tt1111111', '/3/find/tt1111111', '/3/find/tt2222222', '/3/movie/42','/3/tv/42']);
});

