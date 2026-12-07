import { fileIdentity, playbackIdentity } from './confirmations.js';
import { createEmbeddedProbe, filenameLanguageHints } from './embedded.js';
import { cached, fetchJson } from './http.js';
import { namesFor } from './languages.js';
import { createStreamMatcher, parseVideoId, videoFilenames, videoHash } from './match.js';
import { streamSourceTimeoutSeconds } from './settings.js';

export const shortlistLimit = 12;
export const fastMatchMinimum = 8;
const fastSourceTimeoutMs = 5000;
const fullSourceRetryTimeoutMs = 8000;
const transientNetworkCodes = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'EPIPE', 'ENETUNREACH', 'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET'
]);
const probeBudget = 16;
const probeConcurrency = 6;
const probeRetryBudget = 3;
const probeExtraBudget = 8;
const recoveryProbeTimeout = 4000;
const recoveryBudgetMs = 6500;

function rowScore({ matches, embeddedLangs }) {
  return Math.max(matches[0]?.score ?? 0, embeddedLangs.length ? 2 : 0);
}

// Kick off container probes as soon as stream URLs are known so they overlap the
// subtitle provider searches. The budget covers the top streams by upstream order.
async function inspectProbe(probe, stream, options) {
  try {
    if (typeof probe.inspect === 'function') return await probe.inspect(stream, options);
    return { languages: await probe(stream, options) };
  } catch {
    return { failed: true, retryable: true };
  }
}

async function probeStreams(streams, probe, languages) {
  const results = new Map();
  const failures = new Map();
  const unknown = new Set();
  const seen = new Set();
  const candidates = [];
  for (const stream of streams) {
    const url = typeof stream?.url === 'string' ? stream.url : '';
    if (!url || seen.has(url)) continue;
    const hinted = filenameLanguageHints(stream);
    if (languages.every((code) => hinted.includes(code))) continue;
    seen.add(url);
    candidates.push(stream);
    if (candidates.length >= probeBudget + probeExtraBudget + 1) break;
  }
  const first = candidates.slice(0, probeBudget);
  const queue = first.values();
  const worker = async () => {
    for (const stream of queue) {
      const result = await inspectProbe(probe, stream);
      if (result.failed) failures.set(stream.url, { stream, retryable: result.retryable });
      if (result.languages !== undefined) results.set(stream.url, result.languages);
      else if (!result.failed) unknown.add(stream.url);
    }
  };
  await Promise.all(Array.from({ length: Math.min(probeConcurrency, first.length) }, worker));
  return { results, failures, unknown, remaining: candidates.slice(probeBudget), unchecked: false };
}

async function recoverProbes(probed, probe) {
  const retries = [...probed.failures.values()]
    .filter(({ retryable }) => retryable).slice(0, probeRetryBudget)
    .map(({ stream }) => stream);
  const remaining = probed.remaining.slice(0, probeExtraBudget);
  const batch = [...retries, ...remaining];
  const queue = batch.values();
  const signal = AbortSignal.timeout(recoveryBudgetMs);
  const options = { timeout: recoveryProbeTimeout, signal };
  probed.unchecked = probed.remaining.length > remaining.length;
  const worker = async () => {
    for (const stream of queue) {
      if (signal.aborted) {
        probed.unchecked = true;
        break;
      }
      const result = await inspectProbe(probe, stream, options);
      if (result.failed) probed.failures.set(stream.url, { stream, retryable: result.retryable });
      else probed.failures.delete(stream.url);
      if (result.languages !== undefined) probed.results.set(stream.url, result.languages);
      else if (!result.failed) probed.unknown.add(stream.url);
    }
  };
  await Promise.all(Array.from({ length: Math.min(probeConcurrency, batch.length) }, worker));
}

function markEmbedded(rows, probed, languages) {
  for (const row of rows) {
    const hinted = filenameLanguageHints(row.stream);
    const found = probed.get(row.stream.url) ?? [];
    row.embeddedLangs = [...new Set([...hinted, ...found])].filter((code) => languages.includes(code));
  }
  rows.sort((a, b) => rowScore(b) - rowScore(a));
}

function upstreamStreamUrl(manifestUrl, type, id) {
  const url = new URL(manifestUrl);
  url.pathname = url.pathname.replace(/\/manifest\.json$/, `/stream/${type}/${id}.json`);
  return url;
}

function rankedRows(streams, sets, video, confirmations) {
  const grouped = sets.map(({ provider, candidates }) => {
    const byLang = new Map();
    for (const candidate of candidates) {
      const group = byLang.get(candidate.lang) ?? [];
      group.push(candidate);
      byLang.set(candidate.lang, group);
    }
    return { provider, groups: [...byLang.values()] };
  });
  const rows = streams.map((stream) => {
    const fileKey = confirmations && fileIdentity(stream, video);
    const confirmed = fileKey && confirmations.get(fileKey);
    let matchStream;
    const matches = grouped.flatMap(({ provider, groups }) => {
      if (confirmed?.provider === provider.id) {
        return [{ provider, score: 4, release: confirmed.release, lang: confirmed.lang ?? 'el', selection: confirmed }];
      }
      return groups.flatMap((group) => {
        matchStream ??= createStreamMatcher(stream, video);
        const match = matchStream(group);
        return match ? [{ ...match, provider }] : [];
      });
    }).sort((a, b) => b.score - a.score);
    return { stream, fileKey, matches };
  }).sort((a, b) => (b.matches[0]?.score ?? 0) - (a.matches[0]?.score ?? 0));

  const seen = new Set();
  return rows.filter(({ stream }) => {
    const identity = playbackIdentity(stream);
    if (identity === null) return true;
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}

export function subtitleSelection({ subtitle, release, provider, selection, lang }, video) {
  if (selection) return selection;
  const code = lang ?? subtitle.lang;
  if (provider.id === 'subdl') {
    return { provider: provider.id, path: subtitle.path, single: subtitle.single, release, lang: code, video };
  }
  if (provider.id === 'subsource') {
    return { provider: provider.id, fileId: subtitle.fileId, single: subtitle.single, release, lang: code, video };
  }
  return { provider: provider.id, fileId: subtitle.fileId, release, lang: code };
}

function mergeCandidates(set, extra) {
  const entries = new Map();
  for (const candidate of [...set.candidates, ...extra]) {
    const key = JSON.stringify([candidate.fileId ?? candidate.path, candidate.videoHash]);
    const previous = entries.get(key);
    entries.set(key, previous ? { ...previous, releases: [...new Set([...previous.releases, ...candidate.releases])] } : candidate);
  }
  set.candidates = [...entries.values()];
}

function releaseFilename(stream) {
  const value = stream.behaviorHints?.filename ?? stream.filename;
  if (typeof value !== 'string' || /:\/\//.test(value)) return '';
  return videoFilenames(stream)[0]?.slice(0, 240) ?? '';
}

export function diagnosticsName(stream) {
  return releaseFilename(stream) || 'Stream with no filename';
}

function usableStreamResult(result) {
  return result.status === 'fulfilled' && Array.isArray(result.value?.streams);
}

function shouldRetryStreamSource(result) {
  if (result.status !== 'rejected') return false;
  const error = result.reason;
  if (Number.isInteger(error?.status)) return error.status === 408 || (error.status >= 500 && error.status < 600);
  if (error?.name === 'TimeoutError') return true;
  const code = error?.cause?.code ?? error?.code;
  return transientNetworkCodes.has(code) || (code == null && error?.name === 'TypeError' && error.message === 'fetch failed');
}

export function createLookup({ config, providers, fetcher, confirmations, logger, cache, originalLanguage, probeFetcher = fetcher,
  probe = createEmbeddedProbe({ fetcher: probeFetcher, cache }) }) {
  const languages = config.languages ?? [];
  const timeout = config.streamSourceTimeoutMs ?? streamSourceTimeoutSeconds.default * 1000;
  const streamsByTitle = cached(async (type, id) => {
    const urls = config.manifestUrls.map((url) => upstreamStreamUrl(url, type, id));
    const query = (url, timeBudget) => fetchJson(url, fetcher, { timeout: timeBudget });
    const first = await Promise.allSettled(urls.map((url) => query(url, timeout)));
    if (first.some((result) => usableStreamResult(result) && result.value.streams.length)) return first;

    // Only wait again when there are no streams and a full source may recover.
    // Keep successful empty responses and permanent errors unchanged.
    const positions = first.flatMap((result, index) => shouldRetryStreamSource(result) ? [index] : []);
    if (!positions.length) return first;
    const second = await Promise.allSettled(positions.map((index) =>
      query(urls[index], Math.min(timeout, fullSourceRetryTimeoutMs))));
    positions.forEach((index, retryIndex) => { first[index] = second[retryIndex]; });
    return first;
  }, { ttl: 20_000, capacity: 24, shouldCache: (upstreams) => upstreams.every(usableStreamResult) });

  async function checkFastSource(type, id, video, setsPending) {
    const url = upstreamStreamUrl(config.fastManifestUrl, type, id);
    const response = await fetchJson(url, fetcher, { timeout: Math.min(timeout, fastSourceTimeoutMs) }).catch(() => null);
    if (!Array.isArray(response?.streams) || response.streams.length < fastMatchMinimum) return null;
    const sets = await setsPending;
    if (sets.some((set) => !set.available)) return null;

    const streams = response.streams.filter((stream) => stream && typeof stream === 'object' && playbackIdentity(stream) !== null);
    const rows = rankedRows(streams, sets, video, confirmations);
    const selected = rows.filter(({ matches }) => matches.some(({ score }) => score >= 2)).slice(0, shortlistLimit);
    const coversLanguages = languages.every((code) => selected.filter(({ matches }) =>
      matches.some(({ lang, score }) => lang === code && score >= 2)
    ).length >= fastMatchMinimum);
    if (!coversLanguages) return null;

    // Use filename hints on the fast path so media probes cannot hold up an exact match.
    markEmbedded(selected, new Map(), languages);
    return { video, selected, upstreamFailures: 0, sets };
  }

  return async (type, id, { allowFast = false, allowOriginalFallback = false } = {}) => {
    const video = parseVideoId(type, id);
    if (!video || !config.manifestUrls?.length || !providers.length) return null;
    const languagePending = allowOriginalFallback && config.showOriginalLanguageStreams && originalLanguage
      ? Promise.resolve().then(() => originalLanguage(video)).catch(() => null)
      : null;
    const inSelectedLanguage = async () => languages.includes(await languagePending);
    const upstreamsPending = streamsByTitle(`${type}:${id}`, type, id);
    const setsPending = Promise.all(providers.map(async (provider) => {
      try {
        return { provider, candidates: await provider.search(video), available: true };
      } catch {
        return { provider, candidates: [], available: false };
      }
    }));
    if (allowFast && config.fastManifestUrl && languages.length) {
      // The fast path is subtitle-only, so use the full list for a confirmed selected original language.
      const fastPending = checkFastSource(type, id, video, setsPending).then(async (result) =>
        result && !(await inSelectedLanguage()) ? result : null);
      const fullReady = upstreamsPending.then((results) =>
        results.some((result) => usableStreamResult(result) && result.value.streams.length) ? null : fastPending);
      const early = await Promise.race([fastPending, fullReady]);
      if (early) return early;
    }
    const upstreams = await upstreamsPending;
    const usable = upstreams.filter(usableStreamResult);
    const streams = usable.flatMap((result) => result.value.streams).filter((stream) => stream && typeof stream === 'object');
    const upstreamFailures = upstreams.length - usable.length;
    const probing = probeStreams(streams, probe, languages);
    const sets = await setsPending;
    if (upstreamFailures) logger.warn('A stream add-on could not return results.');
    if (sets.some((set) => !set.available)) logger.warn('A subtitle provider could not return results.');

    const hashProvider = sets.find(({ provider, available }) => available && provider.searchHash);
    const hashes = hashProvider ? [...new Set(streams.map(videoHash).filter(Boolean))].slice(0, 2) : [];
    if (hashes.length) {
      const extra = await Promise.allSettled(hashes.map((hash) => hashProvider.provider.searchHash(video, hash)));
      mergeCandidates(hashProvider, extra.filter(({ status }) => status === 'fulfilled').flatMap(({ value }) => value));
    }

    let rows = rankedRows(streams, sets, video, confirmations);
    const selectedOriginal = await inSelectedLanguage();
    let searchedMore = false;
    if (!selectedOriginal && streams.length && !rows[0]?.matches.length) {
      const filenames = [...new Set(streams.map(releaseFilename).filter(Boolean))];
      const filename = filenames.find((name) => /\b1080p\b/i.test(name)) ?? filenames[0] ?? '';
      await Promise.all(sets.map(async (set) => {
        if (!set.available || !set.provider.searchMore) return;
        searchedMore = true;
        try {
          mergeCandidates(set, await set.provider.searchMore(video, filename));
        } catch {
          set.extraFailed = true;
        }
      }));
      if (searchedMore) rows = rankedRows(streams, sets, video, confirmations);
    }

    const probed = await probing;
    markEmbedded(rows, probed.results, languages);
    const isMatched = ({ matches, embeddedLangs }) => matches.length > 0 || embeddedLangs.length > 0;
    if (!selectedOriginal && !rows.some(isMatched) && (probed.failures.size || probed.remaining.length)) {
      await recoverProbes(probed, probe);
      markEmbedded(rows, probed.results, languages);
    }

    const matchedRows = rows.filter(isMatched);
    // Keep ranked subtitle matches when available without making them a prerequisite.
    const eligible = selectedOriginal
      ? rows.filter(({ stream }) => playbackIdentity(stream) !== null ||
        /^[a-f0-9]{40}$/i.test(stream.infoHash ?? ''))
      : matchedRows;
    const selected = config.shortlist !== false ? eligible.slice(0, shortlistLimit) : rows;
    return {
      video, rows, selected, matchedRows, upstreamFailures, sets, searchedMore,
      sourceCount: selectedOriginal ? eligible.length : streams.length, languages, probeFailures: probed.failures.size, uncheckedProbes: probed.unchecked, unknownProbes: probed.unknown.size
    };
  };
}

export function emptyResult(report) {
  const one = report.languages?.length === 1 ? namesFor(report.languages) : null;
  if (!report.sourceCount) {
    return report.upstreamFailures
      ? { title: 'Stream source unavailable', detail: 'A stream source could not be reached.' }
      : { title: 'No streams available', detail: 'Your stream sources returned no streams.' };
  }
  if (report.upstreamFailures || report.sets.some(({ available, extraFailed }) => !available || extraFailed)) {
    return { title: 'Match check incomplete', detail: 'No matches found in the available results. A provider search failed.' };
  }
  if (report.probeFailures || report.uncheckedProbes || report.unknownProbes) {
    return { title: 'Match check incomplete', detail: 'Some video files could not be checked for embedded subtitles. Try again.' };
  }
  if (report.sets.some(({ candidates }) => candidates.length)) {
    return one
      ? { title: `No ${one} subtitle match`, detail: `${one} subtitles were found for other releases. No available stream matched their release details.` }
      : { title: 'No subtitle match', detail: 'Subtitles in your languages were found for other releases. No available stream matched their release details.' };
  }
  return one
    ? { title: `No ${one} subtitles found`, detail: `Your subtitle providers returned no usable ${one} subtitles for this title.` }
    : { title: 'No subtitles found', detail: 'Your subtitle providers returned no usable subtitles in your languages for this title.' };
}
