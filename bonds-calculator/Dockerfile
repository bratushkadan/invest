# syntax=docker/dockerfile:1

FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS frontend
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY web/index.html web/vite.config.js ./
COPY web/src ./src
RUN npm test && npm run build

FROM --platform=$BUILDPLATFORM golang:1.26-bookworm AS backend
ARG TARGETOS
ARG TARGETARCH
# go-sqlite3 requires CGO: cross-compile C as well as Go on ARM build hosts.
RUN case "$TARGETARCH" in \
      amd64) compiler=gcc-x86-64-linux-gnu ;; \
      arm64) compiler=gcc-aarch64-linux-gnu ;; \
      *) echo "Unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac \
    && apt-get update \
    && apt-get install -y --no-install-recommends "$compiler" \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY *.go ./
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    go test ./... && go vet ./... \
    && case "$TARGETARCH" in \
         amd64) compiler=x86_64-linux-gnu-gcc ;; \
         arm64) compiler=aarch64-linux-gnu-gcc ;; \
       esac \
    && CGO_ENABLED=1 GOOS="$TARGETOS" GOARCH="$TARGETARCH" CC="$compiler" \
       go build -trimpath -ldflags="-s -w" -o /out/invest .

FROM debian:bookworm-slim AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 invest \
    && useradd --uid 10001 --gid invest --no-create-home --shell /usr/sbin/nologin invest \
    && install -d -o invest -g invest /app/data
WORKDIR /app
COPY --from=backend /out/invest /app/invest
COPY --from=frontend /src/web/dist /app/web/dist
USER 10001:10001
VOLUME ["/app/data"]
EXPOSE 8080
ENTRYPOINT ["/app/invest"]
CMD ["-addr", "0.0.0.0:8080", "-db", "/app/data/invest.db", "-web", "/app/web/dist"]
