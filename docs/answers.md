# Answers file

`install.sh --answers FILE` takes any of these keys; anything missing is asked (or, with
`--yes` or no keyboard, takes the default). See `answers.example.json`.

| Key | Values |
|---|---|
| `mediaServer` | `"plex"`, `"jellyfin"` or `"none"` |
| `apps` | `"recommended"`, `"everything"` or a list of app ids (`["sonarr", "radarr", "seerr"]`); dependencies are added |
| `media` | `"auto"` (best disk found), a folder (`"/mnt/data/boxset"`), or `{"format": "sdb"}` to format that blank disk. A disk is never formatted unless named here or typed in at the prompt |
| `timezone` | e.g. `"Europe/London"` |
| `vpn` | `"none"`, or `{"provider", "type", "countries", "values": {FIELD: value}}`; providers and their fields are in `packages/catalog/src/vpn.ts` |
| `staticIp` | `"keep"` (fix the PC at the address it has now), `"dhcp"` (leave it to the router) or an address like `"192.168.1.50"` (not allowed over SSH: it would cut the session) |
| `password` | the admin password for jovi and the apps; `""` makes one up |
| `plexSignIn` | `true`: print a Plex sign-in link and wait up to 10 minutes for it (even without a keyboard); `false`: skip; leave out to ask |
| `preferences` | `true` / `false`: import our preferences and tweaks at the end |
| `confirm` | `true` skips the final "Go ahead?" |

| `comicvineKey` | optional free ComicVine API key: Mylar3 can search for comics straight away |
| `tmdbKey` | optional free TMDb API key: with a Plex sign-in, boxset writes Kometa's config and starts it |
