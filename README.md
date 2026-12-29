# Rubedo

RUst BackEnd for DOcker, named after the red stage that completes the
alchemists' work.

A web UI for Docker that uses about 2 MB of memory: a 4 MB binary, in a 46 MB
image with Docker Compose.
It is an independent port of the window of [Kiri](https://github.com/libracoder/kiri)
(Apache-2.0) to the browser and any standard Docker Engine.

Containers, Compose projects, images, volumes and networks; live logs and
stats; a real terminal in any container; files; pulls with progress; disk usage
and cleanup; 41 languages.

![Compose projects with their containers, state, ports and size](screenshots/01-compose-projects.png)

| | |
|---|---|
| ![A compose file being edited, beside what Apply would do to each service](screenshots/03-edit-compose-file.png) Edit a compose file and see what Apply would do | ![A project's services and what each depends on](screenshots/02-project-structure.png) A project's services and what they need |
| ![Live charts of a container's CPU, memory, network and processes](screenshots/05-live-stats.png) Live stats | ![A container's logs, coloured by level](screenshots/06-logs.png) Logs |
| ![Commands run in a container](screenshots/07-terminal.png) Terminal | ![A failed container, the reason from its log, and a field for the missing password](screenshots/09-why-it-failed.png) Why a container failed |

More in [screenshots](screenshots).

## Run it

```sh
docker build -t rubedo .
docker run -d --name rubedo -p 127.0.0.1:8080:8080 \
  -v /var/run/docker.sock:/var/run/docker.sock rubedo
```

Then open <http://localhost:8080>.

On a server or NAS, copy [compose.example.yaml](compose.example.yaml) to
`compose.yaml`, put `RUBEDO_AUTH=me:a-long-password` in a file named `.env`
beside it, and run `docker compose up -d --build`. Then open
`http://<its address>:8080` from any computer on your network.

> [!WARNING]
> Whoever can use the Docker socket is root on its host, and so is whoever can
> open this page. Keep it on `127.0.0.1`, or set `RUBEDO_AUTH` and put HTTPS in
> front of it: a password over plain HTTP can be read on the way.

## Settings

| Variable | Default | |
|---|---|---|
| `DOCKER_HOST` | `unix:///var/run/docker.sock` | Or `tcp://host:2375`. No TLS, no `ssh://`. |
| `RUBEDO_LISTEN` | `0.0.0.0:8080` | Address and port. |
| `RUBEDO_AUTH` | none | `user:password`, asked for by the browser. |
| `RUBEDO_HOSTS` | none | Names the page may be opened under, such as `docker.example.com`, with commas. IP addresses, `localhost`, names without a dot and `.local`, `.lan`, `.internal`, `.home.arpa` always work. Not needed with `RUBEDO_AUTH`, unless a proxy in front changes `Host`. |
| `RUBEDO_PROJECTS` | none | A folder with a folder for each Compose project, such as `/opt/stacks`, by its path on the Docker host or in Rubedo's container. See [Compose files](#compose-files). |

To run it as another user, give it the socket's group: `--user 65534
--group-add $(stat -c %g /var/run/docker.sock)`.

Requests other websites make are refused, by `Origin`, `Sec-Fetch-Site` and
`Host`, so a page you visit can't reach Docker through your browser.

## Private registries

Sign in under Settings → Registries, for that browser tab. To stay signed in,
run `docker login` on the Docker host, then mount its folder in Rubedo's
container, read-only:

```sh
-v ~/.docker:/root/.docker:ro
```

Rubedo then pulls, checks for updates and applies compose files with those
sign-ins, and never changes them. The page gets them to do so, so whoever can
open it can read them: use an access token that can only read images. Passwords
that Docker keeps in a keychain, as Docker Desktop does, aren't in the folder.

## Compose files

A project's page shows its compose file and `.env`, checks edits as you type,
lists what they would do to each service, and applies them with the real
`docker compose up -d`. The files stay where they are on the Docker host, and
nothing more needs mounting: Rubedo reaches them through short-lived containers
of its own, labelled `rubedo.helper`.

Set `RUBEDO_PROJECTS=/opt/stacks` to also list the projects in that folder that
haven't run, as "Not started": Apply starts them. It looks one level down, for
`compose.yaml`, `compose.yml`, `docker-compose.yml` or `docker-compose.yaml`.
To add a project, make its folder and file there.

- **Mount your projects folder** in Rubedo, and files in it are read and written
  there: `/opt/stacks:/opt/stacks`. Add `:ro` to only view them. If another
  tool started the projects, their labels have the path in *its* container, so
  mount the folder there: `/opt/stacks:/app/data/projects` for Arcane.
- **Other files** are read and written through a container that is never
  started, made from an image the project already has.
- **Relative paths**, such as `./data`, are looked up beside the compose file on
  the Docker host. If that would give a running service another data folder than
  it has now, Apply stops and says so.
- **Checking and applying** runs the Compose in Rubedo's own image, in a
  container limited to 64 MB that is gone soon after. Rubedo itself stays within
  its 20 MB.
- **Start all, Stop all, Restart all and Remove project** run Compose in such a
  container too, so they wait for what `depends_on` says, such as
  `service_healthy`, and finish if you close the page or Rubedo is in the project.
- **Building**: services with `build:` use the engine's classic builder.
- **Another Compose**: if Compose says your Docker's API version is too old, set
  `RUBEDO_COMPOSE_IMAGE` to an image that matches it, such as `docker:24-cli`.
  If a Dockerfile needs BuildKit, set it to `docker:cli`, a 60 MB download.
  Rubedo run outside a container uses `docker:cli` anyway.
- Apply saves nothing if the file is invalid, has changed on the host since you
  opened it, or uses a variable with no value. Services no longer in the file
  are removed; volumes stay.
- Compose sees the project's folder and the folders of its compose files. A
  build context or `env_file` elsewhere, such as `../shared`, isn't found.
- Of several compose files, the first is the one shown.

## What differs from Kiri

- **Not here**, because they need Kiri's own engine: Kubernetes, machines, USB,
  Share, Forge builds, image scans, plugins, and the settings for them.
- **Builds** lists what `docker build` and `docker compose build` ran on that
  host, named after the image. Builds by Rubedo's own Apply or a separate
  `buildx` builder aren't in it.
- **Ports and environment**: Docker can't change a running container, so Rubedo
  makes it again with the same name, volumes, networks and limits, and puts the
  old one back if the new one doesn't start. Files written outside volumes are
  lost; the dialog says so.
- **Compose** projects are found by their containers' labels, so one shows up
  once it has run, or from `RUBEDO_PROJECTS`. See [Compose files](#compose-files).
- **The address** names the page shown, such as `#/compose/web/file`, so reload,
  bookmarks and the browser's Back and Forward work. It also keeps a list's
  filter, search and order (`#/compose?show=running`), a log's search and level,
  and the folder open in Files.
- **The top bar** has Rubedo's name in place of Back and Forward, which the
  browser has. Installed as an app (the browser's menu, over HTTPS or on
  `localhost`), Rubedo has Back and Forward instead.
- **The status bar** says which Docker version it is connected to.
- **Stopped or failed**: Docker doesn't keep who stopped a container, so one that
  exits with 143 or 130, the codes of `docker stop`'s signals, counts as stopped.
- **A service's language** is read from its image, not from its Dockerfile or
  source folder.
- **GPU** tags also mark containers given `/dev/dri`, `/dev/kfd` or `/dev/nvidia*`,
  not only those started with `--gpus`.
- **Terminal** tabs open in containers, not on the host.
- **Registry sign-ins** stay in the browser tab and are forgotten with it, unless
  they are [Docker's own](#private-registries).
- **Image updates**: Settings → General can check once a day, while Rubedo is
  open, whether the tags your containers use have changed in their registries.
  Off by default. A message says so once, and a blue dot on a container's icon
  marks a waiting update; Kiri's mark there, for a container with an address, is
  gone.
  It pulls nothing and doesn't look for newer tags. A check may count towards
  Docker Hub's pull limit; private images need a
  [sign-in](#private-registries), and Settings says so.
- **Docker Hub** search and its list of an image's tags work. For other
  registries, type the tag.
- Layer sizes are Docker's: on disk, not compressed.

## How it works

Kiri's page has no HTTP calls: it sends commands to its app and gets events
back. [ui/web/bridge.js](ui/web/bridge.js) is that app rewritten for the
browser, on top of the Docker Engine API. The server only passes bytes along:

- `/containers`, `/images`, `/volumes`, `/networks`, `/events`, `/exec`,
  `/info`, `/version`, `/system`, `/build`, `/distribution` and `/auth`, with or
  without a version, go to the engine as they are, streams and upgrades
  (`/containers/{id}/attach/ws`) included.
- `/ws` carries logs, stats, pulls and terminals over WebSockets, which don't
  use up the browser's six connections to a host, and the engine's `/grpc` for the
  build history.
- `/kiri/*`, Kiri's own routes, answer 501 with a JSON message.

Kiri's files are in [ui/kiri](ui/kiri), unchanged; every change is listed in
[ui/patches.rs](ui/patches.rs) and made at build time, which fails if one no
longer fits. The terminal is [wterm](https://github.com/vercel-labs/wterm).

To move to a newer Kiri, run `./update-kiri.sh`. It copies Kiri's files, lists
what changed and any command Kiri's page newly sends (each needs an answer in
bridge.js, or does nothing), then builds, which names every patch to fix.

```sh
cargo test
cargo build && node tests/ui.mjs
DOCKER_HOST=tcp://127.0.0.1:2375 cargo run
```

[tests/ui.mjs](tests/ui.mjs) opens the page in Chrome or Edge against a made-up
Docker. Run it after updating Kiri: it finds what still builds and no longer
works. It needs Node 22 and no packages.

## Licence

Apache-2.0, as Kiri and wterm. See [NOTICE](NOTICE).
