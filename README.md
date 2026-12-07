<p align="center">
  <img src="assets/addon-icon.png" alt="" width="80" height="80">
</p>

<h1 align="center">Subs Match for Stremio</h1>

<p align="center">Find the streams that already have matching subtitles in the languages you watch.</p>

<p align="center">
  <a href="#install-in-stremio">Install</a> ·
  <a href="#using-subs-match">Use Subs Match</a> ·
  <a href="#troubleshooting">Troubleshooting</a> ·
  <a href="docs/self-hosting.md">Self-host</a>
</p>

![Subs Match results for The Matrix in Stremio Web, with Exact match labels for English and Greek subtitles](assets/stremio-web-screenshot.jpg)

Subs Match takes the playable streams from your existing Stremio add-on, ranks them by subtitle match, and marks releases with embedded subtitles. It does **not** supply streams itself.

## Install in Stremio

**Before you start:** Get the manifest link for a stream add-on that already works in Stremio (**Addons → Installed → Share addon**, or its setup page). You also need one subtitle provider API key: [SubDL](https://subdl.com/api-doc), [OpenSubtitles](https://www.opensubtitles.com/en/consumers), or [SubSource](https://subsource.net/api-docs).

1. **[Open hosted Configure](https://subsmatch.johncodeos.com/configure).** In **Connections**, paste your stream add-on link and add at least one subtitle provider API key. Use **Add provider** for another service.
2. **Choose your subtitle languages.** Continue to **Install**, then set a configuration password of at least 12 characters and submit.
3. **Install in Stremio.** Choose **Install in Stremio Web** or **Install in Stremio Desktop**. You can also copy the install link and paste it into **Addons → Add addon** in Stremio Web.

Open a movie or episode you know has streams and look for the **Subs Match** group. Keep your private install link to yourself: anyone with the link can fetch the results for that installation.

<details>
<summary>Upgrading from Greek Sub Match?</summary>

Subs Match v0.4.0 uses a new Stremio add-on ID. If **Addons → Installed** still shows **Greek Sub Match**, open **Configure** on that entry and unlock your existing settings. Use its install link to add **Subs Match**. Once **Subs Match** appears in Stremio, uninstall **Greek Sub Match** to avoid duplicate streams. Reusing your existing installation preserves your stream sources, keys, and saved subtitle timings.

</details>

## Using Subs Match

- **Choose a stream.** Look for **Exact match** or **Embedded** in the stream details. By default, the **Matched shortlist** shows up to 12 sources. To see the full list, choose **All streams, matches first** in Configure.
- **Change your settings.** Open **Addons → Installed → Subs Match → Configure** and unlock it with the password you set. The password dialog appears over a locked preview; your settings are only loaded after unlocking. Your install link stays the same when you save settings; reopen the movie or episode to see the new results.
- **Keep subtitles in sync.** Save a timing adjustment for a release you have checked. See [labels and timing](docs/advanced.md#labels-and-timing) for the controls.

### Include streams without subtitles

In Configure, under **Subtitle languages**, turn on **Include unsubtitled streams for titles in my languages**. This option is off by default and applies per installation.

For example, if you select only Greek, the shortlist can include streams for Greek-language movies and series even if the stream has no matching Greek subtitles. Matched streams still come first. Titles in other or unknown languages still require a match. **All streams, matches first** is unchanged because it already shows unmatched streams.

The option uses the title’s original language from TMDB; it does not verify each release’s audio tracks.

## Languages

Pick one or more subtitle languages in Configure. Matching, embedded detection, and legacy-encoding conversion are tuned per language.

English, Greek, Spanish, Portuguese, French, German, Italian, Polish, Russian, Turkish, Romanian, and Arabic. See the [language codes and release notes](docs/advanced.md#languages).

## Troubleshooting

- **No subtitle matches or stream source unavailable.** Open **Check a movie or episode** to see whether your stream source returned files and whether the subtitle providers found any candidates. If the source returns no streams for a TMDB ID, try the same title from Cinemeta.
- **Video plays without sound in Stremio Web.** Some releases use audio formats the browser may be unable to decode, such as Dolby Digital Plus (E-AC-3), TrueHD, or DTS. Try an AAC track or release. Playing the same release in Stremio Desktop can help isolate a browser compatibility issue. [Stremio Web playback limits](https://blog.stremio.com/stremio-tech-update-21-stremio-web-release-android-tv-update-stremio-on-iphone-and-more/)

## More guides

- [Self-host on a Mac or VPS](docs/self-hosting.md), including Caddy and shared signup.
- [Advanced options](docs/advanced.md), including result ordering, speed settings, subtitle timing, and provider details.

## License

Released under the [MIT License](LICENSE).
