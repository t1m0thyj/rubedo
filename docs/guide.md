# User guide

- [Compose files](#compose-files)
- [Private registries](#private-registries)
- [Image updates](#image-updates)
- [What differs from Kiri](#what-differs-from-kiri)

## Compose files

A project's page shows its compose file and `.env`, checks edits as you type,
lists what they would do to each service, and applies them with the real
`docker compose up -d`. The files stay on the Docker host, and nothing more
needs mounting: Rubedo reaches them through short-lived containers of its own,
labelled `rubedo.helper`.

### Projects that haven't run

Set `RUBEDO_PROJECTS=/opt/stacks` to also list the projects in that folder that
haven't run, as "Not started"; Apply starts them. It looks one level down, for
`compose.yaml`, `compose.yml`, `docker-compose.yml` or `docker-compose.yaml`.
To add a project, make its folder and file there.

### Mounting your projects folder

This is optional. With `/opt/stacks:/opt/stacks` mounted, Rubedo reads and
writes the files there. Add `:ro` to only view them.

If another tool started the projects, their labels have the path in *its*
container, so mount the folder there: `/opt/stacks:/app/data/projects` for Arcane.

Files in no mounted folder are read and written through a container that is
never started, made from an image the project already has.

### What Apply does

- It saves nothing if the file is invalid, has changed on the host since you
  opened it, or uses a variable with no value.
- Services no longer in the file are removed; volumes stay.
- Relative paths, such as `./data`, are looked up beside the compose file on the
  Docker host. If that would give a running service another data folder than it
  has now, Apply stops and says so.
- Compose runs from Rubedo's own image, in a container limited to 64 MB that is
  gone soon after. Rubedo itself stays within its 20 MB.

**Start all**, **Stop all**, **Restart all** and **Remove project** run Compose
in such a container too. They wait for what `depends_on` says, such as
`service_healthy`, and finish even if you close the page or Rubedo is in the
project.

### Limits

- Of several compose files, the first is the one shown.
- Compose sees the project's folder and the folders of its compose files. A
  build context or `env_file` elsewhere, such as `../shared`, isn't found.
- Services with `build:` use the engine's classic builder. If a Dockerfile needs
  BuildKit, set `RUBEDO_COMPOSE_IMAGE=docker:cli`, a 60 MB download.
- If Compose says your Docker's API version is too old, set
  `RUBEDO_COMPOSE_IMAGE` to an image that matches it, such as `docker:24-cli`.
- Rubedo run outside a container always uses `docker:cli`, unless that is set.

## Private registries

Sign in under Settings → Registries. That lasts until you close the browser tab.

To stay signed in, run `docker login` on the Docker host, then mount its folder
in Rubedo's container, read-only:

```sh
-v ~/.docker:/root/.docker:ro
```

Rubedo then uses those sign-ins to pull, check for updates and apply compose
files, and never changes them.

- Whoever can open Rubedo can read these sign-ins, and so can anyone on the way
  if it's opened over plain HTTP. Use an access token that can only read images.
- Passwords that Docker keeps in a keychain, as Docker Desktop does, aren't in
  the folder, so Rubedo can't use them.

## Image updates

Settings → General can check once a day, while Rubedo is open, whether the tags
your containers use have changed in their registries. It's off by default.

A message says so once, and a blue dot on a container's icon marks a waiting
update. Nothing is pulled, and newer tags aren't looked for. A check may count
towards Docker Hub's pull limit. Private images need a
[sign-in](#private-registries), and Settings says so.

## What differs from Kiri

**Not here**, because they need Kiri's own engine: Kubernetes, machines, USB,
Share, Forge builds, image scans, plugins, and the settings for them.

**Works differently:**

- **Ports and environment**: Docker can't change a running container, so Rubedo
  makes it again with the same name, volumes, networks and limits, and puts the
  old one back if the new one doesn't start. Files written outside volumes are
  lost; the dialog says so.
- **Compose projects** are found by their containers' labels, so one shows up
  once it has run, or from `RUBEDO_PROJECTS`.
- **Builds** lists what `docker build` and `docker compose build` ran on that
  host, named after the image. Builds by Rubedo's own Apply or a separate
  `buildx` builder aren't in it.
- **Terminal** tabs open in containers, not on the host: in the one you're
  viewing, or else in Rubedo's own.
- **Stopped or failed**: Docker doesn't keep who stopped a container, so one that
  exits with 143 or 130, the codes of `docker stop`'s signals, counts as stopped.
- **The dot on a container's icon** marks an image update. Kiri's marks a
  container with an address.
- **A service's language** is read from its image, not from its Dockerfile or
  source folder.
- **GPU** tags also mark containers given `/dev/dri`, `/dev/kfd` or
  `/dev/nvidia*`, not only those started with `--gpus`.
- **Docker Hub** search and its list of an image's tags work. For other
  registries, type the tag.
- **Layer sizes** are Docker's: on disk, not compressed.

**For the browser:**

- The address names the page shown, with its filters, so reload, bookmarks, Back
  and Forward work.
- Rubedo can be installed as an app from the browser's menu, over HTTPS or on
  `localhost`. It then has its own Back and Forward.
