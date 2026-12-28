# syntax=docker/dockerfile:1

# rust:alpine builds for musl natively, so the binary is static on amd64 and arm64 alike.
FROM rust:1-alpine AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock build.rs LICENSE NOTICE ./
COPY src src
COPY ui ui
RUN --mount=type=cache,target=/usr/local/cargo/registry --mount=type=cache,target=/src/target \
    cargo build --release --locked && cp target/release/rubedo /rubedo

# Docker Compose, the program alone: services with build: use the engine's own
# builder. For those that need BuildKit, set RUBEDO_COMPOSE_IMAGE=docker:cli.
FROM docker/compose-bin:v5.8.1 AS compose

# Alpine for its shell and wget, which the short-lived compose containers use.
FROM alpine:3
COPY --from=compose /docker-compose /usr/local/bin/docker-compose
COPY --from=build /rubedo /rubedo
# Tells Rubedo that its own image can run compose (ui/web/compose.js).
LABEL rubedo.compose=1
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=4s CMD ["/rubedo", "healthcheck"]
ENTRYPOINT ["/rubedo"]
