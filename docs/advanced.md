# Advanced options

[Back to the README](../README.md)

## Speed and results

In **Configure → Advanced options**, **Stream source timeout (seconds)** sets how long Subs Match waits for each full stream source. It defaults to 15 seconds and accepts whole numbers from 1 to 30. Subtitle searches and media checks can add time. If no full source returns streams and a request times out or fails temporarily, Subs Match retries that request once within the same load, for at most eight additional seconds. Successful empty replies and rate limits do not trigger this retry.

Keep your main stream add-on link in **Stream sources**. To enable early results, add a separate **Fast stream add-on link** under **Advanced options**, such as an AIOStreams Fast variant. Subs Match queries both at the same time and gives the fast source up to five seconds, within your configured timeout. It returns an early shortlist if it finds at least eight exact-or-better matches per selected language before the full stream list arrives. Otherwise it uses the full search. When the original-language option applies to a title, Subs Match also uses the full search to include eligible streams without subtitle matches.

An early shortlist uses filename hints for embedded subtitles. The full search also checks media tracks and is used for **Check a movie or episode** and **All streams, matches first**. Subs Match can reuse completed shortlists for up to one minute; an incomplete empty result is not cached. Changes to settings or saved timing apply on the next request.

## How streams are matched

Release names help Subs Match find subtitles for the same movie or episode without confusing different sources, resolutions, or release groups. Saved timings and video-hash matches rank ahead of exact and likely filename matches. In the full search, Subs Match can check embedded subtitle tracks in Matroska or MP4 files and can use release-name hints such as `Greek subs`. Both result modes collapse duplicate playback sources.

## Show Subs Match first

1. Open a third-party add-on manager and sign in with the same Stremio account. [CineBye](https://cinebye.elfhosted.com/)
2. Drag **Subs Match** above your stream provider add-ons and sync the new order to your account.
3. Reload Stremio Web and reopen the movie or episode.

## Labels and timing

Every marker in the stream details starts with the flag of the matched language. Here is what they mean (shown for Greek):

| Label | Meaning |
| --- | --- |
| `🇬🇷 Embedded` | Greek subtitles were detected in the video or inferred from the release name |
| `🇬🇷 Exact match` | A subtitle file with the exact release name is available |
| `🇬🇷 Greek subtitles · Likely · …` | A probable release match (group, source, or resolution lines up) |
| `🇬🇷 Greek subtitles · Video hash match` | The provider verified this subtitle against the file's video hash |
| `🇬🇷 Greek subtitles · Confirmed timing` | You checked playback and saved the sync for this file |

Other languages use the same wording with their own flag and name — `🇫🇷 French subtitles · Likely · …`, `🇷🇺 Embedded`, and so on. A stream can show two markers at once, for example `🇬🇷 Embedded · Exact match`. Use **Exact and likely match label position** in Configure to place the labels at the start, after the first line, or at the end of the stream details.

**Saving a timing.** After playback, find the stream by the short File ID shown on its subtitle label, enter an optional delay in seconds, and press **Timing is good**. A positive number shows the subtitles later. A negative number shows them earlier. **Remove confirmation** undoes it. Confirmations apply to the exact file, identified by video hash, filename plus byte size, or playback source. They are stored in `.confirmations.json` for the owner and in `.installations/` for shared installations.

**Checking a title.** Open **Check a movie or episode** in Configure and paste a Stremio detail link, IMDb ID, or TMDB ID. You get the stream count, each subtitle provider’s status, and the release details behind the best matches.

## Languages

Pick one or more subtitle languages in Configure. Matching, embedded detection, and legacy-encoding conversion are tuned per language.

| Code | Language | Code | Language | Code | Language |
| --- | --- | --- | --- | --- | --- |
| `en` | English | `ru` | Russian | `it` | Italian |
| `pt` | Portuguese | `es` | Spanish | `fr` | French |
| `de` | German | `pl` | Polish | `ro` | Romanian |
| `el` | Greek | `tr` | Turkish | `ar` | Arabic |

Greek release-name tuning (`GRE`, `GR`, `Ελληνικά`…) is the deepest; the others follow their own release-name markers and native subtitle words. Portuguese also accepts Brazilian release forms (`PT-BR`, `BR`, `Brazilian`). Each subtitle is converted using its own language's legacy encoding — windows-1253 for Greek, windows-1251 for Russian, windows-1250 for Polish and Romanian, and so on — when it is not UTF-8.

## Subtitle providers

- **SubDL** — searches by IMDb or TMDB ID, and retries with the release filename when needed. ZIP packs are scanned for the right episode.
- **OpenSubtitles** — REST API on the anonymous download quota. (The separately installed *OpenSubtitles v3* add-on does not hand this matcher an API key.) Falls back to a second results page or a representative release filename, and uses video hashes supplied by the stream add-on for hash lookups.
- **SubSource** — searches by IMDb ID using release names, for both movies and episodes.

All providers serve SRT as UTF-8 WebVTT. If one provider is unavailable, the others can still supply matches. SubDL and OpenSubtitles accept IMDb and TMDB IDs, including AIOMetadata episode IDs such as `tmdb:123456:2:3`. Release metadata is used to estimate timing compatibility.

## Development

Run `node --test` from this folder with Node.js 22 or later. The ZIP tests use `/usr/bin/zip` to create fixtures and `/usr/bin/unzip` to read them. The suite covers local settings, stream ranking, ZIP episode selection, embedded-subtitle detection, multi-language matching, and simulated subtitle API search and downloads.
