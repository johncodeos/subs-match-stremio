# Self-host Subs Match

[Back to the README](../README.md)

## Run on a Mac

1. Double-click **`Start.command`** and leave its Terminal window open. You need Node.js 22 or later. The launcher can also use the Node.js bundled with ChatGPT when available.
2. Open **`http://127.0.0.1:7331/configure`** — or double-click `Configure.command`.
3. Paste the install link of a Stremio add-on that supplies playable streams — from **Addons → Installed → Share addon**, or its own setup page. It looks like `https://example.com/manifest.json`. A second source fits in the optional field below.
4. Enter at least one subtitle API key, check the subtitle languages you want, set a configuration password, and press **Save settings**.
5. Select **Install in Stremio Web**, **Install in Stremio Desktop**, or **Copy install link** to install by URL.

Get API keys here: [SubDL](https://subdl.com/api-doc) · [OpenSubtitles](https://www.opensubtitles.com/en/consumers) · [SubSource](https://subsource.net/api-docs)

**Good to know**

- If Stremio Web cannot reach the local add-on in Chrome or Brave, allow **Apps on device** for `web.stremio.com` in that browser's site settings.
- After changing settings, refresh the movie or episode to see new results. The install link stays the same when settings or the password change.
- Saved stream links go in multiline boxes, one link per box. The eye button next to each API key reveals or hides it.
- Settings live in `.settings.json` with owner-only permissions. If you forget the configuration password, open the loopback Configure page on the host to set a new one.
- The installed add-on's **Configure** button in Stremio unlocks your saved settings. Local installations can also open `http://127.0.0.1:7331/manifest.json` directly.

## Host on a VPS

Run one instance per owner. The private install link grants Stremio access; the password you choose unlocks its Configure page. Keep first-time setup and password recovery available through SSH.

1. **Install** Node.js 22+, `unzip`, and [Caddy](https://caddyserver.com/docs/install) on the VPS. Point a hostname such as `addon.example.com` at it. Run the app as an unprivileged user in a persistent directory — keep port `7331` on loopback, open ports `80`/`443` for Caddy.
2. **Configure** — copy `.env.example` to `.env`, then `chmod 600 .env`:

   ```dotenv
   HOST=127.0.0.1
   PORT=7331
   PUBLIC_URL=https://addon.example.com
   ```

3. **Route HTTPS** through Caddy. Only the generated install token paths are forwarded; everything else gets `404`, and the root Configure page stays on loopback. [Caddy HTTPS setup](https://caddyserver.com/docs/automatic-https)

   ```caddyfile
   addon.example.com {
       @stremio {
           method GET POST OPTIONS
           path_regexp ^/install/[a-f0-9]{64}/(manifest[.]json|addon-icon[.]png|stream/(movie|series)/[A-Za-z0-9:]+[.]json|track/[A-Za-z0-9_-]+[.][A-Za-z0-9_-]+[.]vtt|configure(/(check|reveal|logout|fields[.]js))?)$
       }
       handle @stremio {
           reverse_proxy 127.0.0.1:7331
       }
       handle {
           respond 404
       }
   }
   ```

4. **Run** the app with `node --env-file=.env src/server.js` under your service manager. Then open an SSH tunnel and visit `http://127.0.0.1:7332/configure` to save stream links, API keys, languages, preferences, and the configuration password. [OpenSSH port forwarding](https://man.openbsd.org/ssh.1)

   ```sh
   ssh -N -L 127.0.0.1:7332:127.0.0.1:7331 your-user@addon.example.com
   ```

5. **Install** with the Web or Desktop button, or copy the install link. Check that the generated HTTPS manifest loads and that the bare `/manifest.json` and `/configure` return `404`. The installed add-on's **Configure** button opens the password prompt.

**Keep credentials private.** Anyone with a private install link can fetch its stream results. Keep install links, source manifests, and provider keys out of public posts and Git history. Limit access to application and proxy logs and redact install tokens before sharing logs. Store `.env`, `.settings.json`, `.confirmations.json`, `.probe-cache.json`, and `.installations/` on the VPS and in private backups. [GitHub guidance on storing secrets](https://docs.github.com/en/get-started/learning-to-code/storing-your-secrets-safely)

## Shared Configure page

To let other people install from one hosted site, deploy the VPS setup above with `PUBLIC_SIGNUP=1` in `.env`. On the public hostname, each visitor opens `/configure`, enters a stream add-on link and a subtitle API key, picks languages, sets a password, and selects **Continue to install**. The next screen offers Web and Desktop install buttons and a copyable link. Visitors can unlock their saved settings with **Configure** in Stremio. The host administrator keeps using the loopback address through the SSH tunnel.

Add this block to the same Caddy site, next to the private installation matcher, keeping the fallback `404` handler:

```caddyfile
@signup {
    method GET POST
    path / /configure /configure/fields.js /addon-icon.png
}
handle @signup {
    reverse_proxy 127.0.0.1:7331
}
```

Shared-page users must supply stream add-on manifest URLs on public HTTPS hostnames — local addresses, this add-on's own hostname, and redirecting stream endpoints are rejected. The server validates and pins the public DNS address before connecting to each user-supplied source. Add VPS network rules to block outbound access to private infrastructure as a second layer. [OWASP guidance on server-side requests](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)

Keep `.installations/` in private, persistent storage with your other settings. It holds separate provider keys, salted password hashes, and timing confirmations per installation. This mode is designed for one Node process per data directory, supports up to 200 installations, and rate-limits signups and stream requests.

## Enable the original-language option

Set a TMDB v3 `TMDB_API_KEY` in the server environment, or supply a systemd credential named `tmdb-original-language` (it takes precedence). Restart the service after enabling it. This makes the checkbox available; each installation still chooses whether to turn it on. See [how the checkbox behaves](../README.md#include-streams-without-subtitles).
