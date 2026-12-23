# Tesllyfin

Tesllyfin is a 100% client-side Jellyfin player for the Tesla in-car browser. It is built for a passenger watching while the car is in Drive: Tesla freezes `<video>` elements out of Park, so Tesllyfin never uses `<video>` or `<audio>` tags. Video is decoded with WebCodecs onto a canvas, and audio is decoded with WebCodecs onto the Web Audio clock.

The production site is a static build that can be hosted on GitHub Pages at [https://calebtung.github.io/tesllyfin/](https://calebtung.github.io/tesllyfin/) or any other static host.

## Requirements

- A Jellyfin server with a public **HTTPS** URL
- CORS enabled for the site origin (Jellyfin echoes the request Origin by default on current releases)
- A Tesla browser with WebCodecs (`VideoDecoder` / `AudioDecoder`) over HTTPS
- Passenger use only. The driver must keep their attention on the road.

Tesllyfin does not ship with a server URL, username, or password. Sign in with Jellyfin Quick Connect or username/password. Only the server URL, access token, user ID, and device ID are stored in `localStorage`.

## Local development

```bash
npm install
npm run dev
```

```bash
npm test
npm run build
npx playwright install chromium
npm run smoke
```

Hash routes keep GitHub Pages happy (`#/login`, `#/home`, `#/demo/home`). Asset URLs are relative (`base: "./"`), so the same build works at `/tesllyfin/` or at a domain root.

## GitHub Pages

The primary branch is `master`. `.github/workflows/deploy.yml` builds and deploys on every push to `master`.

1. Push this repository to GitHub.
2. In **Settings → Pages**, set the source to **GitHub Actions**.
3. Push to `master` (or run the workflow manually).

## Playback pipeline

1. `POST /Items/{id}/PlaybackInfo` with a DeviceProfile that disables direct play and requests H.264 + stereo AAC HLS, capped by the selected quality tier.
2. Fetch playlists and segments with `fetch()`.
3. Demux with Mediabunny.
4. Decode video with `VideoDecoder` and draw frames to `<canvas>`.
5. Decode audio with `AudioDecoder` and schedule buffers on `AudioContext`.
6. Report progress to `/Sessions/Playing*` and tear down the transcode with `DELETE /Videos/ActiveEncodings`. Closing the tab or leaving the Tesla browser sends the same stop and encoding-delete calls with `fetch(..., { keepalive: true })` so Jellyfin does not wait for a session timeout.

Quality tiers: Auto, Low (~0.7 Mbps), Medium (~1.5 Mbps, default), High (~3 Mbps), Ultra (~5.5 Mbps).

## Tesla notes

- Open Tesllyfin over HTTPS. WebCodecs is unavailable on insecure origins.
- Drive window is about 773×601 CSS px; the UI uses large touch targets and right-biased player controls.
- If audio drops, use **Restart Audio**. Toggling the Camera app or holding the Bluetooth audio control can also restore the cabin output.
- Built-in diagnostics check WebCodecs, Web Audio, WebGL MCU generation, viewport, and Jellyfin HTTPS/CORS.
