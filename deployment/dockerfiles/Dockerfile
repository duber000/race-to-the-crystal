# Race to the Crystal - Game Server
# Multi-stage build: transpile Kukicha → Go, compile static binary, copy to slim runtime

# Builder: the Go version go.mod names, and the Kukicha release the vendored
# stdlib is pinned to (.kukicha/stdlib/KUKICHA_VERSION). Bump them together
# with go.mod and the vendored stdlib -- a compiler older than the sources
# fails at the transpile step.
FROM golang:1.27.5-bookworm AS builder

ARG KUKICHA_VERSION=v0.86.14

# Install kukicha compiler
RUN go install kukicha.org/kukicha/cmd/kukicha@${KUKICHA_VERSION}

WORKDIR /src

# Copy module files and vendored stdlib first for layer caching
COPY go.mod go.sum ./
COPY .kukicha/ .kukicha/
RUN go mod download

# Copy only the packages the game server depends on
COPY game/ game/
COPY shared/ shared/
COPY server/ server/

# Remove stale transpiled Go files so kukicha regenerates from .kuki source
RUN find game/ shared/ server/ -name 'main.go' -delete

# Transpile .kuki → .go. `kukicha build` on the main package transpiles its
# whole import closure (shared/, game/, server/); on a library package it is
# an error, so there is nothing to gain from listing the packages one by one.
# --skip-build leaves the compile to the explicit, static go build below.
# KUKICHA_TOOLCHAIN=local never downloads another Go toolchain: the image
# already carries the one go.mod names. A compiler that does not match the
# vendored stdlib fails here, loudly -- on purpose; the pin check used to be
# disabled, which is how the compiler pin came to lag six minor versions.
RUN KUKICHA_TOOLCHAIN=local kukicha build --skip-build ./server/

# Compile a static binary to a known path
RUN CGO_ENABLED=0 GOOS=linux go build -o /game-server ./server/


FROM debian:bookworm-slim

RUN adduser --disabled-password --gecos "" appuser && \
    apt-get update && \
    apt-get install -y --no-install-recommends curl && \
    rm -rf /var/lib/apt/lists/*

COPY --from=builder /game-server /usr/local/bin/game-server

USER appuser

ENV HTTP_PORT=8080

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
    CMD curl -sf http://localhost:${HTTP_PORT}/api/games || exit 1

CMD ["/usr/local/bin/game-server"]
