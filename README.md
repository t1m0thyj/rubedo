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

![Compose projects with their containers, state, ports and size](docs/screenshots/01-compose-projects.png)

| | |
|---|---|
| ![A compose file being edited, beside what Apply would do to each service](docs/screenshots/03-edit-compose-file.png) Edit a compose file and see what Apply would do | ![A project's services and what each depends on](docs/screenshots/02-project-structure.png) A project's services and what they need |
| ![Live charts of a container's CPU, memory, network and processes](docs/screenshots/05-live-stats.png) Live stats | ![A container's logs, coloured by level](docs/screenshots/06-logs.png) Logs |
| ![Commands run in a container](docs/screenshots/07-terminal.png) Terminal | ![A failed container, the reason from its log, and a field for the missing password](docs/screenshots/09-why-it-failed.png) Why a container failed |

More in [docs/screenshots](docs/screenshots).

## Run it

```sh
docker run -d --name rubedo -p 127.0.0.1:8080:8080 \
  -v /var/run/docker.sock:/var/run/docker.sock ghcr.io/t1m0thyj/rubedo
```

Then open <http://localhost:8080>.

On a server or NAS, copy [compose.example.yaml](compose.example.yaml) to
`compose.yaml`, put `RUBEDO_AUTH=me:a-long-password` in a file named `.env`
beside it, and run `docker compose up -d`. Then open
`http://<its address>:8080` from any computer on your network.

The image is for amd64 and arm64. To build it yourself, see
[Development](docs/development.md#build-and-test).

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
| `RUBEDO_PROJECTS` | none | A folder with a folder for each Compose project, such as `/opt/stacks`, by its path on the Docker host or in Rubedo's container. See [Compose files](docs/guide.md#compose-files). |
| `RUBEDO_COMPOSE_IMAGE` | Rubedo's own | Another image with Docker Compose, if yours [needs one](docs/guide.md#limits). |

To run it as another user, give it the socket's group: `--user 65534
--group-add $(stat -c %g /var/run/docker.sock)`.

Requests other websites make are refused, by `Origin`, `Sec-Fetch-Site` and
`Host`, so a page you visit can't reach Docker through your browser.

## Good to know

- **Compose files** can be edited and applied without mounting anything more.
- **Private images** need a sign-in: for one browser tab under Settings →
  Registries, or [with `docker login`](docs/guide.md#private-registries) to stay
  signed in.
- **Image updates** can be checked once a day, if you turn it on in Settings →
  General. Nothing is pulled.
- **Not here**, because they need Kiri's own engine: Kubernetes, machines, USB,
  Share, Forge builds, image scans and plugins.

## More

- [User guide](docs/guide.md): Compose files, private registries, image updates,
  and what differs from Kiri
- [Development](docs/development.md): how it works, tests, and moving to a newer
  Kiri

## Licence

Apache-2.0, as Kiri and wterm. See [NOTICE](NOTICE).
