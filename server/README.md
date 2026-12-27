# SeEnder relay

The small program that lets two people edit one project at the same time. It passes edits and cursors along, keeps each shared project ("room") on disk, holds the light copies of the media, and can serve the web app itself, so a school Mac needs one address and nothing else.

There are no accounts and no tracking. Whoever has the invite link can watch and change that project, so send it only to people you trust with it. The secret is the part after `#`, which browsers do not send when they load the page.

## Run it at home

```sh
npm run build          # in the SeEnder folder: makes dist/, the web app
cd server
npm install
npm start
```

It answers on `http://127.0.0.1:8787`, on this computer only. In SeEnder press **Share**, give that as the server address, and copy the link.

## For a school Mac

A school Mac needs only Chrome or Safari and the link. It does need an **https** address: browsers only allow the video tools SeEnder uses on secure pages (plain `http://` works only for `localhost`). Two ways:

- **A tunnel or reverse proxy** (for example Cloudflare Tunnel, Tailscale Funnel or Caddy) that gives you an `https://` address and forwards to `127.0.0.1:8787`, WebSockets included. Start the server with `SEENDER_PUBLIC=1`, because every visitor then looks like this computer.
- **Your own certificate**: set `SEENDER_TLS_CERT` and `SEENDER_TLS_KEY` to the two files and `SEENDER_HOST=0.0.0.0`. The Mac has to trust the certificate.

Then open SeEnder at that address, press **Share**, and send the link. The server address fills itself in.

## Upload limit

Optional, for a home connection shared with online games. With `SEENDER_GAME_CHECK` set, sending media out of the home network while someone plays is held to 1500 KB/s. The server asks that address before and during each send; only the answer `0` lifts the limit, so no answer also limits. Without the setting there is no limit. The desktop app does the same for its own uploads to a server outside the home network.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `SEENDER_HOST` | `127.0.0.1` | `0.0.0.0` lets other computers connect |
| `SEENDER_PORT` | `8787` | port |
| `SEENDER_DATA` | `server/data` | where rooms and media are kept |
| `SEENDER_DIST` | `../dist` | the built web app |
| `SEENDER_PUBLIC` | off | `1`: treat every connection as outside the home |
| `SEENDER_GAME_CHECK` | none | address that answers `1` while a game runs and `0` when not |
| `SEENDER_TLS_CERT`, `SEENDER_TLS_KEY` | none | serve https directly |
| `SEENDER_MAX_ROOMS` | `100` | |
| `SEENDER_MAX_FILE_MB` | `2048` | largest media file |
| `SEENDER_MAX_DISK_MB` | `20000` | all rooms together |

Anyone who can reach the server can make a room, up to these limits. To remove a room, stop the server and delete its folder in `SEENDER_DATA`.
