import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLookup } from '../src/lookup.js';
import { createAddon, readConfig } from '../src/server.js';

const video = '/stream/series/tt1234567:2:3.json';
const apiManifest = new URL('https://streams.example/config%3Dprivate/manifest.json?token=private');
const source = {
  url: 'https://streams.example/video.mp4',
  name: 'Source 1080p',
  description: 'Original stream details',
  behaviorHints: { filename: 'Show.S02E03.1080p.YTS.AG.mp4', videoSize: 999 },
  subtitles: [{ id: 'legacy', url: 'https://streams.example/track.vtt', lang: 'eng' }]
};
const unmatched = { ...source, url: 'https://streams.example/alternate.mp4', behaviorHints: { filename: 'Show.S02E03.1080p.Bluray-SPARKS.mp4' } };

async function listen(t, config, dependencies) {
  const server = createAddon({ shortlist: false, languages: ['el'], ...config, publicUrl: 'http://127.0.0.1' }, dependencies);
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  return (path, options) => fetch(origin + path, options);
}

test('manifest exposes Configure and only declares movie and series streams', async (t) => {
  const get = await listen(t, {});
  const manifest = await get('/manifest.json');
  assert.equal(manifest.headers.get('Access-Control-Allow-Origin'), '*');
  const descriptor = await manifest.json();
  assert.deepEqual(descriptor.resources, ['stream']);
  assert.deepEqual(descriptor.types, ['movie', 'series']);
  assert.deepEqual(descriptor.catalogs, []);
  assert.equal(descriptor.behaviorHints.configurable, true);
  assert.equal(descriptor.logo, 'http://127.0.0.1/addon-icon.png');
  const icon = await get(new URL(descriptor.logo).pathname);
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get('Content-Type'), 'image/png');
  assert.equal(Buffer.from(await icon.arrayBuffer()).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.deepEqual(await (await get('/stream/movie/tt1234567.json')).json(), { streams: [] });
  assert.equal((await get('/demo.vtt')).status, 404);
});

test('live mode requests the right episode, ranks it and delivers a signed caption URL', async (t) => {
  const { description, ...sourceFields } = source;
  const legacySource = { ...sourceFields, title: description };
  const seen = [];
  const fetcher = async (url) => {
    seen.push(url);
    if (url.host === 'streams.example') return Response.json({ streams: [unmatched, legacySource] });
    if (url.host === 'api.subdl.com') return Response.json({
      status: true, results: [{ imdb_id: 'tt1234567' }], subtitles: [{
        release_name: '1080p - 720p YTS.AG',
        unpack_files: [{ season: 2, episode: 3, name: 'Show.S02E03.1080p.YTS.AG.srt', language: 'EL', url: '/subtitle/123/file' }]
      }]
    });
    assert.equal(url.href, 'https://dl.subdl.com/subtitle/123/file');
    return new Response('1\n00:00:01,000 --> 00:00:03,500\nΕλληνικά\n');
  };
  const get = await listen(t, { manifestUrls: [apiManifest], apiKey: 'example-key' }, { fetcher });
  const [response, repeated] = await Promise.all([get(video), get(video)]);
  const { streams } = await response.json();
  assert.equal((await repeated.json()).streams.length, 2);
  assert.equal(seen.filter((url) => url.host === 'api.subdl.com').length, 1);
  const upstream = seen.find((url) => url.host === 'streams.example');
  assert.equal(upstream.pathname, '/config%3Dprivate' + video);
  assert.equal(upstream.searchParams.get('token'), 'private');
  const query = seen.find((url) => url.host === 'api.subdl.com').searchParams;
  assert.equal(query.get('season_number'), '2');
  assert.equal(query.get('episode_number'), '3');
  assert.equal(query.get('languages'), 'EL');
  assert.equal(streams[0].description, 'Original stream details\n🇬🇷 Exact match');
  assert.equal(Object.hasOwn(streams[0], 'title'), false);
  assert.deepEqual(streams[1], unmatched);
  assert.deepEqual(streams[0].behaviorHints, source.behaviorHints);
  assert.equal(streams[0].subtitles[0].id, 'legacy');
  const track = new URL(streams[0].subtitles[1].url).pathname;
  const captions = await get(track);
  assert.match(captions.headers.get('Content-Type'), /^text\/vtt/);
  assert.match(await captions.text(), /WEBVTT[\s\S]+Ελληνικά/);
  assert.equal((await get(track.replace(/(^\/track\/)./, '$1_'))).status, 404);
});

test('keeps upstream results if SubDL is unavailable', async (t) => {
  const warnings = [];
  const fetcher = async (url) => url.host === 'streams.example'
    ? Response.json({ streams: [source, unmatched] }) : new Response(null, { status: 429 });
  const get = await listen(t, { manifestUrls: [apiManifest], apiKey: 'example-key' }, {
    fetcher, logger: { warn: (message) => warnings.push(message) }
  });
  assert.deepEqual(await (await get(video)).json(), { streams: [source, unmatched] });
  assert.equal(warnings.length, 1);
  assert.ok(!warnings[0].includes('example-key'));
});

test('returns and caches a fast shortlist while the full source is still loading', async (t) => {
  const fastManifestUrl = new URL('https://fast.example/manifest.json');
  const fastStreams = Array.from({ length: 8 }, (_, index) => ({ ...source, url: `https://fast.example/video-${index}.mp4` }));
  const full = Promise.withResolvers();
  const requests = [];
  let probes = 0;
  const fetcher = async (url) => {
    requests.push(url.hostname);
    if (url.hostname === 'streams.example') return full.promise;
    if (url.hostname === 'fast.example') return Response.json({ streams: fastStreams });
    return Response.json({ status: true, subtitles: [{
      season: 2, episode: 3, release_name: 'Show.S02E03.1080p.YTS.AG', language: 'EL', url: '/subtitle/example.srt'
    }] });
  };
  const get = await listen(t, { manifestUrls: [apiManifest], fastManifestUrl, apiKey: 'test-key', shortlist: true }, {
    fetcher, probe: async () => { probes += 1; return []; }
  });
  try {
    const response = await get(video, { signal: AbortSignal.timeout(2500) });
    const result = await response.json();
    assert.deepEqual(result.streams.map(({ url }) => url), fastStreams.map(({ url }) => url));
    assert.ok(result.streams.every(({ description }) => description.includes('Exact match')));
    const repeat = await get(video, { signal: AbortSignal.timeout(2500) });
    assert.deepEqual(await repeat.json(), result);
    assert.deepEqual(requests.sort(), ['api.subdl.com', 'fast.example', 'streams.example']);
    assert.equal(probes, 0);
  } finally {
    full.resolve(Response.json({ streams: [source] }));
  }
});

test('waits for the full source when the fast shortlist misses a selected language', async (t) => {
  const fastManifestUrl = new URL('https://fast.example/manifest.json');
  const fastStreams = Array.from({ length: 8 }, (_, index) => ({ ...source, url: `https://fast.example/video-${index}.mp4` }));
  let fastRequests = 0;
  let fullProbes = 0;
  const fetcher = async (url) => {
    if (url.hostname === 'fast.example') {
      fastRequests += 1;
      return Response.json({ streams: fastStreams });
    }
    if (url.hostname === 'streams.example') {
      await new Promise(setImmediate);
      return Response.json({ streams: [source] });
    }
    return Response.json({ status: true, subtitles: [{
      season: 2, episode: 3, release_name: 'Show.S02E03.1080p.YTS.AG', language: 'EL', url: '/subtitle/example.srt'
    }] });
  };
  const config = { manifestUrls: [apiManifest], fastManifestUrl, apiKey: 'test-key', languages: ['el', 'fr'] };
  const dependencies = { fetcher, probe: async () => { fullProbes += 1; return ['fr']; } };
  const get = await listen(t, { ...config, shortlist: true }, dependencies);
  const { streams } = await (await get(video)).json();
  assert.deepEqual(streams.map(({ url }) => url), [source.url]);
  assert.match(streams[0].description, /🇫🇷🇬🇷 Embedded/);
  assert.equal(fullProbes, 1);
  assert.equal(fastRequests, 1);

  const getAll = await listen(t, config, dependencies);
  await (await getAll(video)).json();
  assert.equal(fastRequests, 1);
});

test('retries a failed source immediately and reuses a recovered shortlist for a minute', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  let sourceRequests = 0;
  let probes = 0;
  const fetcher = async (url) => {
    if (url.hostname !== 'streams.example') return Response.json({ data: [] });
    if (++sourceRequests === 1) return new Response(null, { status: 503 });
    return Response.json({ streams: [source] });
  };
  const get = await listen(t, { manifestUrls: [apiManifest], openSubtitlesKey: 'test-key', shortlist: true }, {
    fetcher, probe: async () => { probes += 1; return ['el']; }, logger: { warn() {} }
  });
  const stream = async () => (await (await get(video)).json()).streams[0];
  assert.equal((await stream()).url, source.url);
  assert.equal((await stream()).url, source.url);
  t.mock.timers.tick(59_000);
  assert.equal((await stream()).url, source.url);
  assert.equal(sourceRequests, 2);
  assert.equal(probes, 1);
  t.mock.timers.tick(1000);
  assert.equal((await stream()).url, source.url);
  assert.equal(sourceRequests, 3);
  assert.equal(probes, 2);
});

test('delivers the matching episode out of a zipped season pack', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'greek-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file1 = 'Show.S02E02.1080p-YTS.AG.srt';
  const file2 = 'Show.S02E03.1080p-[YTS.AG].srt';
  await writeFile(join(dir, file1), '1\n00:00:01,000 --> 00:00:04,000\nWrong episode\n');
  await writeFile(join(dir, file2), '1\n00:00:01,000 --> 00:00:04,000\nΣωστό επεισόδιο\n');
  execFileSync('/usr/bin/zip', ['-q', 'pack.zip', file1, file2], { cwd: dir });
  const zip = await readFile(join(dir, 'pack.zip'));
  const fetcher = async (url) => {
    if (url.host === 'streams.example') return Response.json({ streams: [source] });
    if (url.host === 'api.subdl.com') return Response.json({
      status: true, subtitles: [{
        season: 2, episode_from: 1, episode_end: 8, full_season: true,
        url: '/subtitle/123-456.zip', releases: ['1080p - 720p YTS.AG'], language: 'EL'
      }]
    });
    return new Response(zip);
  };
  const get = await listen(t, { manifestUrls: [apiManifest], apiKey: 'example-key' }, { fetcher });
  const { streams } = await (await get(video)).json();
  assert.match(await (await get(new URL(streams[0].subtitles[1].url).pathname)).text(), /Σωστό επεισόδιο/);
});

test('a manifest URL is needed from a stream provider and secrets stay in local config', () => {
  assert.equal(readConfig({}).host, '127.0.0.1');
  assert.equal(readConfig({ SUBDL_API_KEY: 'placeholder' }).apiKey, 'placeholder');
  assert.throws(() => readConfig({ STREAM_ADDON_MANIFEST: 'https://example.com/configure' }), /manifest.json/);
});

test('combines configured stream add-ons and tolerates one being unavailable', async (t) => {
  const secondary = new URL('https://backup.example/manifest.json');
  const queried = [];
  let primaryLookups = 0;
  const fetcher = async (url) => {
    queried.push(url.host);
    if (url.host === 'streams.example') {
      if (url.pathname.includes('/stream/')) primaryLookups++;
      return new Response(null, { status: 503 });
    }
    if (url.host === 'backup.example') return Response.json({ streams: [unmatched, source] });
    return Response.json({ status: true, subtitles: [{
      season: 2, episode: 3, release_name: '1080p - 720p YTS.AG',
      language: 'Greek', url: '/subtitle/123-456.zip'
    }] });
  };
  const get = await listen(t, { manifestUrls: [apiManifest, secondary], apiKey: 'example-key' }, {
    fetcher, logger: { warn() {} }
  });
  const { streams } = await (await get(video.replaceAll(':', '%3A'))).json();
  assert.deepEqual(new Set(queried), new Set(['streams.example', 'backup.example', 'api.subdl.com']));
  assert.equal(primaryLookups, 1);
  assert.match(streams[0].description, /Likely · YTS/);
  assert.deepEqual(streams[1], unmatched);
});

test('uses the TMDB title and episode ID passed by AIOMetadata', async (t) => {
  const fetcher = async (url) => {
    if (url.host === 'streams.example') {
      assert.match(url.pathname, /\/stream\/series\/tmdb:54321:2:3\.json$/);
      return Response.json({ streams: [source] });
    }
    assert.equal(url.searchParams.get('tmdb_id'), '54321');
    assert.equal(url.searchParams.get('imdb_id'), null);
    assert.equal(url.searchParams.get('season_number'), '2');
    assert.equal(url.searchParams.get('episode_number'), '3');
    return Response.json({ status: true, results: [{ tmdb_id: 54321 }], subtitles: [{
      season: 2, episode: 3, release_name: '1080p - 720p YTS.AG',
      language: 'EL', url: '/subtitle/123-456.zip'
    }] });
  };
  const get = await listen(t, { manifestUrls: [apiManifest], apiKey: 'example-key' }, { fetcher });
  const manifest = await (await get('/manifest.json')).json();
  assert.ok(manifest.idPrefixes.includes('tmdb:'));
  const { streams } = await (await get('/stream/series/tmdb:54321:2:3.json')).json();
  assert.match(streams[0].description, /Likely · YTS/);
});

test('OpenSubtitles works on its own and uses its download API with no credential sent to the file host', async (t) => {
  const seen = [];
  const fetcher = async (url, options) => {
    seen.push({ url, options });
    if (url.host === 'streams.example') return Response.json({ streams: [unmatched, source] });
    if (url.pathname.endsWith('/subtitles')) return Response.json({ data: [{
      attributes: {
        language: 'el', release: '1080p - 720p YTS.AG',
        feature_details: { parent_imdb_id: 1234567, season_number: 2, episode_number: 3 },
        files: [{ file_id: 41, file_name: 'Show.S02E03.1080p.YTS.AG.srt' }]
      }
    }, {
      attributes: {
        language: 'el', release: 'Show.S02E03.1080p.Bluray-SPARKS',
        feature_details: { parent_imdb_id: 1234567, season_number: 2, episode_number: 4 },
        files: [{ file_id: 42, file_name: 'Show.S02E03.1080p.Bluray-SPARKS.srt' }]
      }
    }] });
    if (url.pathname.endsWith('/download')) return Response.json({ link: 'https://www.opensubtitles.com/download/subfile/show.srt' });
    assert.equal(url.host, 'www.opensubtitles.com');
    return new Response('1\n00:00:01,000 --> 00:00:03,000\nΕλληνικά από OpenSubtitles\n');
  };
  const get = await listen(t, { manifestUrls: [apiManifest], openSubtitlesKey: 'open-key' }, { fetcher });
  const { streams } = await (await get(video)).json();
  assert.match(streams[0].description, /(?:^|\n)🇬🇷 Exact match$/);
  assert.deepEqual(streams[1], unmatched);
  const track = streams[0].subtitles[1];
  assert.match(track.label, /OpenSubtitles/);
  assert.match(await (await get(new URL(track.url).pathname)).text(), /Ελληνικά από OpenSubtitles/);
  const search = seen.find(({ url }) => url.pathname.endsWith('/subtitles'));
  assert.equal(search.url.searchParams.get('parent_imdb_id'), '1234567');
  assert.equal(search.url.searchParams.get('episode_number'), '3');
  assert.equal(search.url.searchParams.get('languages'), 'el');
  assert.equal(search.options.headers['Api-Key'], 'open-key');
  const download = seen.find(({ url }) => url.pathname === '/api/v1/download');
  assert.equal(download.options.method, 'POST');
  assert.deepEqual(JSON.parse(download.options.body), { file_id: 41, sub_format: 'srt' });
  const fileRequest = seen.find(({ url }) => url.host === 'www.opensubtitles.com');
  assert.ok(!fileRequest.options.headers?.['Api-Key']);
});

test('keeps an OpenSubtitles match if SubDL is down', async (t) => {
  const fetcher = async (url) => {
    if (url.host === 'streams.example') return Response.json({ streams: [source] });
    if (url.host === 'api.subdl.com') return new Response(null, { status: 429 });
    return Response.json({ data: [{
      attributes: {
        language: 'el', release: '1080p YTS.AG',
        feature_details: { parent_imdb_id: 1234567, season_number: 2, episode_number: 3 },
        files: [{ file_id: 41 }]
      }
    }] });
  };
  const get = await listen(t, {
    manifestUrls: [apiManifest], apiKey: 'test-subdl', openSubtitlesKey: 'test-opensubtitles'
  }, { fetcher, logger: { warn() {} } });
  const { streams } = await (await get(video)).json();
  assert.match(streams[0].description, /Likely · YTS/);
  assert.match(streams[0].subtitles[1].label, /OpenSubtitles/);
});

test('shortlists 12 matches and collapses identical playback URLs', async (t) => {
  const matched = Array.from({ length: 13 }, (_, index) => ({
    ...source, url: `https://streams.example/movie-${index}.mp4`
  }));
  const fetcher = async (url) => {
    if (url.host === 'streams.example') return Response.json({ streams: [unmatched, matched[0], ...matched] });
    return Response.json({ status: true, subtitles: [{
      season: 2, episode: 3, release_name: '1080p - 720p YTS.AG', language: 'EL', url: '/subtitle/123-456.zip'
    }] });
  };
  const get = await listen(t, { manifestUrls: [apiManifest], apiKey: 'test-key', shortlist: true }, { fetcher });
  const { streams } = await (await get(video)).json();
  assert.equal(streams.length, 12);
  assert.equal(new Set(streams.map((stream) => stream.url)).size, 12);
  assert.ok(streams.every((stream) => /Likely · YTS/.test(stream.description)));
});

test('checks another OpenSubtitles results page when the first page yields no match', async (t) => {
  const pages = [];
  const fetcher = async (url) => {
    if (url.host === 'streams.example') return Response.json({ streams: [source] });
    const page = url.searchParams.get('page');
    pages.push(page);
    return Response.json({ total_pages: 2, data: page === '2' ? [{ attributes: {
      language: 'el', release: 'Show.S02E03.1080p.YTS.AG',
      feature_details: { season_number: 2, episode_number: 3 }, files: [{ file_id: 77 }]
    } }] : [] });
  };
  const get = await listen(t, { manifestUrls: [apiManifest], openSubtitlesKey: 'test-key' }, { fetcher });
  const { streams } = await (await get(video)).json();
  assert.deepEqual(pages, [null, '2']);
  assert.match(streams[0].description, /(?:^|\n)🇬🇷 Exact match$/);
});

test('labels only provider-verified matching video hashes', async (t) => {
  const hash = '1234567890abcdef';
  const first = { ...source, behaviorHints: { videoHash: hash } };
  const fetcher = async (url) => {
    if (url.host === 'streams.example') return Response.json({ streams: [unmatched, first] });
    const searchedHash = url.searchParams.get('moviehash');
    if (!searchedHash) return Response.json({ data: [] });
    assert.equal(searchedHash, hash);
    const feature_details = { season_number: 2, episode_number: 3 };
    return Response.json({ data: [
      { attributes: { language: 'el', feature_details, moviehash_match: false, files: [{ file_id: 81 }] } },
      { attributes: { language: 'el', feature_details, moviehash_match: true, files: [{ file_id: 82 }] } }
    ] });
  };
  const get = await listen(t, { manifestUrls: [apiManifest], openSubtitlesKey: 'test-key' }, { fetcher });
  const { streams } = await (await get(video)).json();
  assert.match(streams[0].description, /Video hash match/);
  assert.deepEqual(streams[1], unmatched);
  const selection = JSON.parse(Buffer.from(new URL(streams[0].subtitles[1].url).pathname.split('/').at(-1).split('.')[0], 'base64url'));
  assert.equal(selection.fileId, 82);
});

test('the Greek shortlist shows a title-check link when releases do not match', async (t) => {
  const fetcher = async (url) => {
    if (url.host === 'streams.example') return Response.json({ streams: [unmatched] });
    return Response.json({ data: [{
      attributes: {
        language: 'el', release: '720p WEB-DL YTS',
        feature_details: { season_number: 2, episode_number: 3 }, files: [{ file_id: 77 }]
      }
    }] });
  };
  const get = await listen(t, { manifestUrls: [apiManifest], openSubtitlesKey: 'test-key', shortlist: true }, { fetcher, probe: async () => [] });
  const { streams } = await (await get(video)).json();
  assert.deepEqual(streams, [{
    name: 'Subs Match',
    description: 'No Greek subtitle match\nCheck this title for details.',
    externalUrl: 'http://127.0.0.1/configure/check?id=tt1234567%3A2%3A3'
  }]);
});

test('streams with embedded Greek subtitles are labeled and kept in the shortlist', async (t) => {
  const hinted = {
    url: 'https://streams.example/embedded.mp4', name: '1080p', description: 'Embedded release\n2.4 GB',
    behaviorHints: { filename: 'Show.S02E03.1080p.WEB-DL.GRE.mp4', videoSize: 999 }
  };
  const fetcher = async (url) => {
    if (url.host === 'streams.example') return Response.json({ streams: [unmatched, hinted] });
    return Response.json({ data: [] });
  };
  const get = await listen(t, { manifestUrls: [apiManifest], openSubtitlesKey: 'test-key', shortlist: true }, {
    fetcher, probe: async () => undefined
  });
  const { streams } = await (await get(video)).json();
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, hinted.url);
  assert.equal(streams[0].description, 'Embedded release\n2.4 GB\n🇬🇷 Embedded');
});

test('container probing adds the Embedded label next to a subtitle match', async (t) => {
  const probed = { ...source, url: 'https://streams.example/probed.mp4' };
  const fetcher = async (url) => {
    if (url.host === 'streams.example') return Response.json({ streams: [unmatched, probed] });
    return Response.json({ status: true, subtitles: [{
      season: 2, episode: 3, release_name: '1080p - 720p YTS.AG', language: 'EL', url: '/subtitle/123-456.zip'
    }] });
  };
  const probe = async (stream) => stream.url === probed.url ? ['el'] : undefined;
  const get = await listen(t, { manifestUrls: [apiManifest], apiKey: 'test-key', shortlist: true }, { fetcher, probe });
  const { streams } = await (await get(video)).json();
  assert.equal(streams.length, 1);
  assert.match(streams[0].description, /(?:^|\n)🇬🇷 Embedded · Likely · YTS$/);
  assert.equal(streams[0].subtitles.length, 2);
});

test('a filename hint does not hide additional embedded subtitle languages', async (t) => {
  const hinted = {
    ...source,
    behaviorHints: { filename: 'Show.S02E03.1080p.WEB-DL.GRE.mkv' }
  };
  const fetcher = async (url) => url.host === 'streams.example'
    ? Response.json({ streams: [hinted] })
    : Response.json({ data: [] });
  const get = await listen(t, {
    manifestUrls: [apiManifest], openSubtitlesKey: 'test-key', languages: ['el', 'fr'], shortlist: true
  }, { fetcher, probe: async () => ['el', 'fr', 'de'] });

  const { streams } = await (await get(video)).json();
  assert.equal(streams.length, 1);
  assert.match(streams[0].description, /(?:^|\n)🇬🇷🇫🇷 Embedded$/);
});

test('container probes reuse free slots while preserving the probe limit and order', async () => {
  const streams = Array.from({ length: 17 }, (_, index) => ({ ...source, url: `https://streams.example/probe-${index}.mp4` }));
  const firstStarted = Promise.withResolvers();
  const releaseFirst = Promise.withResolvers();
  const started = [];
  let active = 0;
  let peak = 0;
  const lookup = createLookup({
    config: { manifestUrls: [apiManifest], languages: ['el'] },
    providers: [{ id: 'fixture', search: async () => [] }],
    fetcher: async () => Response.json({ streams }),
    logger: console,
    probe: async (stream) => {
      started.push(stream.url);
      peak = Math.max(peak, ++active);
      if (stream.url === streams[0].url) {
        firstStarted.resolve();
        await releaseFirst.promise;
      } else {
        await Promise.resolve();
      }
      active -= 1;
      return ['el'];
    }
  });

  const result = lookup('series', 'tt1234567:2:3');
  try {
    await firstStarted.promise;
    await new Promise(setImmediate);
    assert.deepEqual(started, streams.slice(0, 16).map(({ url }) => url));
    assert.equal(peak, 6);
  } finally {
    releaseFirst.resolve();
  }
  const report = await result;
  assert.deepEqual(report.matchedRows.map(({ stream }) => stream.url), started);
});

test('SubSource finds Greek movie releases and serves the selected episode from its own archive', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'greek-subsource-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const movieRelease = 'Movie.2026.2160p.HDR.BluRay-GRP';
  const episodeRelease = 'Show.S02E03.1080p.YTS.AG';
  const episodeName = `${episodeRelease}.srt`;
  const otherName = 'Show.S02E04.1080p.YTS.AG.srt';
  await writeFile(join(directory, episodeName), '1\n00:00:01,000 --> 00:00:03,500\nΕπεισόδιο 3\n');
  await writeFile(join(directory, otherName), '1\n00:00:01,000 --> 00:00:03,500\nΕπεισόδιο 4\n');
  execFileSync('/usr/bin/zip', ['track.zip', otherName, episodeName], { cwd: directory });
  const archive = await readFile(join(directory, 'track.zip'));
  const fetcher = async (url, options) => {
    if (url.host === 'streams.example') {
      const movie = url.pathname.includes('/movie/');
      return Response.json({ streams: movie ? [{ ...source, behaviorHints: { filename: `${movieRelease}.mkv` } }] : [unmatched, source] });
    }
    assert.equal(url.origin, 'https://api.subsource.net');
    assert.equal(options.headers['X-API-Key'], 'local-test-key');
    assert.equal(options.redirect, 'error');
    assert.equal(url.search.includes('local-test-key'), false);
    if (url.pathname.endsWith('/movies/search')) {
      assert.equal(url.searchParams.get('imdb'), 'tt1234567');
      assert.equal(url.searchParams.get('searchType'), 'imdb');
      const series = url.searchParams.get('type') === 'series';
      assert.equal(url.searchParams.get('season'), series ? '2' : null);
      return Response.json({ success: true, data: [{ imdbId: 'tt1234567', movieId: series ? 31 : 30, season: series ? 2 : null }] });
    }
    if (url.pathname.endsWith('/subtitles')) {
      assert.equal(url.searchParams.get('language'), 'greek');
      assert.equal(url.searchParams.has('foreignParts'), false);
      const movieId = Number(url.searchParams.get('movieId'));
      assert.ok([30, 31].includes(movieId));
      if (movieId === 30) return Response.json({ success: true, data: [{ movieId, subtitleId: 41, language: 'greek', releaseInfo: [movieRelease], files: 1 }] });
      return Response.json({ success: true, data: [
        { movieId, subtitleId: 42, language: 'Greek', releaseInfo: [episodeRelease], files: 2 },
        { movieId, subtitleId: 43, language: 'Greek', releaseInfo: ['Show.S02E04.1080p.BluRay-SPARKS'], files: 1 },
        { movieId, subtitleId: 44, language: 'English', releaseInfo: ['Show.S02E03.1080p.BluRay-SPARKS'], files: 1 },
        { movieId, subtitleId: 45, language: 'Greek', foreignParts: true, releaseInfo: ['Show.S02E03.1080p.BluRay-SPARKS'], files: 1 }
      ] });
    }
    assert.equal(url.pathname, '/api/v1/subtitles/42/download');
    return new Response(archive);
  };
  const get = await listen(t, { manifestUrls: [apiManifest], subsourceKey: 'local-test-key' }, { fetcher });
  assert.equal((await (await get('/health.json')).json()).mode, 'live');
  const movie = (await (await get('/stream/movie/tt1234567.json')).json()).streams[0];
  assert.match(movie.description, /(?:^|\n)🇬🇷 Exact match$/);
  const { streams } = await (await get(video)).json();
  assert.equal(streams.length, 2);
  assert.equal(streams[0].url, source.url);
  const track = streams[0].subtitles.find(({ lang }) => lang === 'gre');
  assert.match(track.label, /SubSource/);
  assert.equal(streams[1].subtitles.some(({ lang }) => lang === 'gre'), false);
  const response = await get(new URL(track.url).pathname);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Content-Type'), /^text\/vtt/);
  assert.match(await response.text(), /^WEBVTT\s+1\n00:00:01\.000 --> 00:00:03\.500\nΕπεισόδιο 3\s*$/);
});

test('matches several selected languages and labels each one', async (t) => {
  const seen = [];
  const fetcher = async (url) => {
    seen.push(url);
    if (url.host === 'streams.example') return Response.json({ streams: [unmatched, source] });
    assert.equal(url.searchParams.get('languages'), 'EL,FR');
    return Response.json({
      status: true, results: [{ imdb_id: 'tt1234567' }], subtitles: [{
        release_name: '1080p - 720p YTS.AG',
        unpack_files: [
          { season: 2, episode: 3, name: 'Show.S02E03.1080p.YTS.AG.srt', language: 'EL', url: '/subtitle/123/greek' },
          { season: 2, episode: 3, name: 'Show.S02E03.1080p.YTS.AG.srt', language: 'FR', url: '/subtitle/123/french' }
        ]
      }]
    });
  };
  const get = await listen(t, { manifestUrls: [apiManifest], apiKey: 'example-key', languages: ['el', 'fr'] }, { fetcher });
  const { streams } = await (await get(video)).json();
  assert.match(streams[0].description, /(?:^|\n)🇬🇷 Exact match|🇫🇷 Exact match/);
  const langs = streams[0].subtitles.slice(1).map(({ lang }) => lang).sort();
  assert.deepEqual(langs, ['fre', 'gre']);
});

test('rejects unsupported language codes in settings', () => {
  assert.throws(() => readConfig({ LANGUAGES: 'xx' }), /Unsupported subtitle language code: xx/);
  assert.throws(() => readConfig({ LANGUAGES: '' }), /Choose at least one subtitle language/);
  assert.deepEqual(readConfig({ LANGUAGES: 'fr,el' }).languages, ['el', 'fr']);
});


const noCaptionCandidates = () => Response.json({
  status: true, results: [{ imdb_id: 'tt1234567' }], subtitles: []
});

test('a transient embedded check is retried and shows Greek on the first Stremio request', async (t) => {
  let checks = 0;
  const probe = Object.assign(async () => undefined, {
    inspect: async (_, options) => {
      if (++checks === 1) {
        assert.equal(options, undefined);
        return { failed: true, retryable: true };
      }
      assert.equal(options.timeout, 4000);
      assert.equal(options.signal.aborted, false);
      return { languages: ['el'] };
    }
  });
  const get = await listen(t, { manifestUrls: [apiManifest], apiKey: 'fixture', shortlist: true }, {
    fetcher: async (url) => url.host === 'streams.example'
      ? Response.json({ streams: [source] }) : noCaptionCandidates(),
    probe
  });
  const first = await (await get(video)).json();
  assert.equal(checks, 2);
  assert.equal(first.streams.length, 1);
  assert.equal(first.streams[0].url, source.url);
  assert.match(first.streams[0].description, /🇬🇷 Embedded/);
  const reopened = await (await get(video)).json();
  assert.match(reopened.streams[0].description, /🇬🇷 Embedded/);
  assert.equal(checks, 2);
});

test('an empty result with unresolved embedded checks is explicit and retry work is bounded', async (t) => {
  const sources = Array.from({ length: 5 }, (_, i) => ({ ...source, url: `https://streams.example/video-${i}.mp4` }));
  const counts = new Map();
  const probe = Object.assign(async () => undefined, {
    inspect: async (stream) => {
      counts.set(stream.url, (counts.get(stream.url) ?? 0) + 1);
      return { failed: true, retryable: stream.url !== sources[0].url };
    }
  });
  const get = await listen(t, { manifestUrls: [apiManifest], apiKey: 'fixture', shortlist: true }, {
    fetcher: async (url) => url.host === 'streams.example'
      ? Response.json({ streams: sources }) : noCaptionCandidates(),
    probe
  });
  const { streams } = await (await get(video)).json();
  assert.equal(streams.length, 1);
  assert.match(streams[0].description ?? streams[0].title, /Match check incomplete/);
  assert.equal(counts.get(sources[0].url), 1);
  assert.deepEqual([...counts.values()].sort(), [1, 1, 2, 2, 2]);
});

test('a confirmed embedded match avoids retrying failures on other streams', async (t) => {
  let failedChecks = 0;
  const probe = Object.assign(async () => undefined, {
    inspect: async (stream) => {
      if (stream.url === source.url) return { languages: ['el'] };
      failedChecks += 1;
      return { failed: true, retryable: true };
    }
  });
  const get = await listen(t, { manifestUrls: [apiManifest], apiKey: 'fixture', shortlist: true }, {
    fetcher: async (url) => url.host === 'streams.example'
      ? Response.json({ streams: [source, unmatched] }) : noCaptionCandidates(),
    probe
  });
  const { streams } = await (await get(video)).json();
  assert.equal(streams.length, 1);
  assert.match(streams[0].description, /🇬🇷 Embedded/);
  assert.equal(failedChecks, 1);
});

test('the first stream request can find Greek outside the initial probe shortlist', async (t) => {
  const sources = Array.from({ length: 28 }, (_, i) => ({
    ...source, url: `https://streams.example/video-${i}.mp4`
  }));
  const checked = [];
  const probe = Object.assign(async () => undefined, {
    inspect: async (stream, options) => {
      checked.push(stream.url);
      const position = sources.findIndex((entry) => entry.url === stream.url);
      if (position >= 16) assert.equal(options.timeout, 4000);
      return { languages: position === 19 ? ['el'] : [] };
    }
  });
  const get = await listen(t, { manifestUrls: [apiManifest], apiKey: 'fixture', shortlist: true }, {
    fetcher: async (url) => url.host === 'streams.example'
      ? Response.json({ streams: sources }) : noCaptionCandidates(),
    probe
  });
  const first = await (await get(video)).json();
  assert.equal(first.streams.length, 1);
  assert.equal(first.streams[0].url, sources[19].url);
  assert.match(first.streams[0].description, /🇬🇷 Embedded/);
  assert.equal(checked.length, 24);
  assert.equal(checked.includes(sources[24].url), false);
});

test('reopening keeps the same confirmed shortlist even if another provider timed out', async (t) => {
  let searches = 0;
  let otherChecks = 0;
  const get = await listen(t, { manifestUrls: [apiManifest], apiKey: 'fixture', shortlist: true }, {
    fetcher: async (url) => {
      if (url.host === 'streams.example') return Response.json({ streams: [source, unmatched] });
      searches++;
      return new Response(null, { status: 429 });
    },
    probe: async (stream) => stream.url === source.url || ++otherChecks > 1 ? ['el'] : [],
    logger: { warn() {} }
  });
  const first = await (await get(video)).json();
  assert.equal(first.streams.length, 1);
  assert.match(first.streams[0].description, /🇬🇷 Embedded/);
  const reopened = await (await get(video)).json();
  assert.deepEqual(reopened, first);
  assert.equal(searches, 1);
  assert.equal(otherChecks, 1);
});

test('a completed no-match result stays stable when immediately reopened', async (t) => {
  let checks = 0;
  const get = await listen(t, { manifestUrls: [apiManifest], apiKey: 'fixture', shortlist: true }, {
    fetcher: async (url) => url.host === 'streams.example'
      ? Response.json({ streams: [source] }) : noCaptionCandidates(),
    probe: async () => { checks++; return []; }
  });
  const first = await (await get(video)).json();
  assert.match(first.streams[0].description, /No Greek subtitles found/);
  assert.deepEqual(await (await get(video)).json(), first);
  assert.equal(checks, 1);
});

test('an unreadable container does not turn an inconclusive zero into a cached no-match', async (t) => {
  let checks = 0;
  const get = await listen(t, { manifestUrls: [apiManifest], apiKey: 'fixture', shortlist: true }, {
    fetcher: async (url) => url.host === 'streams.example'
      ? Response.json({ streams: [source] }) : noCaptionCandidates(),
    probe: async () => ++checks === 1 ? undefined : ['el']
  });
  const first = await (await get(video)).json();
  assert.match(first.streams[0].description, /Match check incomplete/);
  const reopened = await (await get(video)).json();
  assert.match(reopened.streams[0].description, /🇬🇷 Embedded/);
  assert.equal(checks, 2);
});

test('a timed-out full source recovers within the same request and is tried only twice', async (t) => {
  let calls = 0;
  let timedOut = false;
  const fetcher = async (url, { signal }) => {
    if (url.hostname !== 'streams.example') return Response.json({ data: [] });
    calls++;
    if (calls === 1) {
      await new Promise((_, reject) => {
        signal.addEventListener('abort', () => {
          timedOut = signal.reason.name === 'TimeoutError';
          reject(signal.reason);
        }, { once: true });
      });
    }
    return Response.json({ streams: [source] });
  };
  const get = await listen(t, {
    manifestUrls: [apiManifest], openSubtitlesKey: 'fixture', shortlist: true, streamSourceTimeoutMs: 25
  }, { fetcher, probe: async () => ['el'] });
  const result = await (await get(video)).json();
  assert.equal(timedOut, true);
  assert.equal(calls, 2);
  assert.equal(result.streams[0].url, source.url);
  assert.match(result.streams[0].description, /🇬🇷 Embedded/);
});

test('a transient stream error is retried once, but permanent errors and empty results are not retried', async (t) => {
  for (const [status, message] of [
    [200, /No streams available/], [401, /Stream source unavailable/], [429, /Stream source unavailable/],
    [503, /Stream source unavailable/]
  ]) {
    let calls = 0;
    const get = await listen(t, { manifestUrls: [apiManifest], openSubtitlesKey: 'fixture', shortlist: true }, {
      fetcher: async (url) => {
        if (url.hostname !== 'streams.example') return Response.json({ data: [] });
        calls++;
        return status === 200 ? Response.json({ streams: [] }) : new Response(null, { status });
      },
      logger: { warn() {} }
    });
    const result = await (await get(video)).json();
    assert.match(result.streams[0].description, message);
    assert.equal(calls, status === 503 ? 2 : 1);
  }
});

test('original-language fallback serves unmatched sources only for selected languages in the opted-in profile', async (t) => {
  const film = '/stream/movie/tt1234567.json';
  const upstreamNotice = { name: 'Notice', externalUrl: 'https://streams.example/status' };
  const lookupCalls = [];
  let subtitleCalls = 0;
  const fetcher = async (url) => {
    if (url.hostname === 'streams.example') return Response.json({ streams: [source, source, unmatched, upstreamNotice] });
    subtitleCalls += 1;
    return Response.json({ status: true, subtitles: [] });
  };
  const config = { manifestUrls: [apiManifest], apiKey: 'example-key', shortlist: true };
  const deps = { fetcher, probe: async () => [], originalLanguage: async (target) => {
    lookupCalls.push(target.type + ':' + target.titleId);
    if (target.titleId === 'tt7654321') throw new Error('Metadata timeout');
    if (target.titleId === 'tt3333333') return null;
    return { tt9999999: 'ko', tt2222222: 'en' }[target.titleId] ?? 'el';
  }};
  const get = await listen(t, { ...config, showOriginalLanguageStreams: true, languages: ['el', 'en'] }, deps);
  const control = await listen(t, config, deps);
  for (const route of [film, video, '/stream/movie/tt2222222.json']) {
    const response = await get(route);
    const result = await response.json();
    assert.deepEqual(result.streams, [source, unmatched]);
    assert.deepEqual(await (await get(route)).json(), result);
  }
  for (const [server, route] of [
    [get, '/stream/movie/tt9999999.json'],
    [get, '/stream/movie/tt3333333.json'],
    [get, '/stream/movie/tt7654321.json'],
    [control, film]
  ]) {
    const { streams } = await (await server(route)).json();
    assert.equal(streams.length, 1);
    assert.equal(streams[0].url, undefined);
    assert.ok(streams[0].externalUrl);
  }
  assert.deepEqual(lookupCalls, ['movie:tt1234567', 'series:tt1234567', 'movie:tt2222222', 'movie:tt9999999', 'movie:tt3333333', 'movie:tt7654321']);
  assert.ok(subtitleCalls >= 2);
});

