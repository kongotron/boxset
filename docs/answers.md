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
| `plexClaim` | a claim code from https://plex.tv/claim (valid 4 minutes) to link Plex to an account on first start; leave out to sign in from Plex later |
| `preferences` | `true` / `false`: import our preferences and tweaks at the end |
| `confirm` | `true` skips the final "Go ahead?" |
