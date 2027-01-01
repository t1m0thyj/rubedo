# Development

## How it works

Kiri's page has no HTTP calls: it sends commands to its app and gets events
back. [ui/web/bridge.js](../ui/web/bridge.js) is that app rewritten for the
browser, on top of the Docker Engine API. The server only passes bytes along:

- `/containers`, `/images`, `/volumes`, `/networks`, `/events`, `/exec`,
  `/info`, `/version`, `/system`, `/build`, `/distribution` and `/auth`, with or
  without a version, go to the engine as they are, streams and upgrades
  (`/containers/{id}/attach/ws`) included.
- `/ws` carries logs, stats, pulls and terminals over WebSockets, which don't
  use up the browser's six connections to a host, and the engine's `/grpc` for the
  build history.
- `/kiri/*`, Kiri's own routes, answer 501 with a JSON message.

Kiri's files are in [ui/kiri](../ui/kiri), unchanged; every change is listed in
[ui/patches.rs](../ui/patches.rs) and made at build time, which fails if one no
longer fits. The terminal is [wterm](https://github.com/vercel-labs/wterm).

## Build and test

```sh
cargo test
cargo build && node tests/ui.mjs
DOCKER_HOST=tcp://127.0.0.1:2375 cargo run
```

[tests/ui.mjs](../tests/ui.mjs) opens the page in Chrome or Edge against a
made-up Docker. It needs Node 22 and no packages.

`docker build -t rubedo .` makes the image. GitHub tests each push to `main`,
then publishes it as `ghcr.io/t1m0thyj/rubedo:latest`; a tag such as `v1.2.3`
becomes `:1.2.3`.

## Moving to a newer Kiri

Run `./update-kiri.sh`. It copies Kiri's files, lists what changed and any
command Kiri's page newly sends (each needs an answer in bridge.js, or does
nothing), then builds, which names every patch to fix.

Then run `tests/ui.mjs`: it finds what still builds and no longer works.
