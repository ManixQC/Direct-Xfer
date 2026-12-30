# Debian 13 (Trixie) carries the vendor security backports for giflib that are
# still missing from Alpine 3.23. Keep the Node major stable for this release,
# but pin the distribution so package provenance does not change silently.
# The rclone toolchain is pinned more strictly because its Go stdlib is copied
# into the final binary and therefore becomes part of the runtime attack surface.
ARG DX_RCLONE_BUILD_VERSION=v1.76.1
ARG DX_RCLONE_GO_BUILD_VERSION=1.26.12
ARG DX_RCLONE_X_CRYPTO_VERSION=v0.61.0
ARG DX_RCLONE_X_IMAGE_VERSION=v0.47.0
ARG DX_RCLONE_X_NET_VERSION=v0.65.0
ARG DX_RCLONE_GRPC_VERSION=v1.86.0
ARG DX_TESSERACT_BUILD_VERSION=5.5.3
ARG DX_TESSERACT_BUILD_COMMIT=db0ec62f81b0737fbbe184d8fea40af5738f8eef
# Keep the already verified immutable Go builder digest. An authenticated,
# SHA-256-pinned official Go 1.26.12 toolchain is overlaid below; this avoids
# depending on a mutable Docker tag for a critical security compiler update.
FROM golang:1.26.6-bookworm@sha256:116d58cbd88c1297624acc6e967a060012422bacf9930927e23fb719189c6f36 AS rclone-builder
ARG DX_RCLONE_BUILD_VERSION
ARG DX_RCLONE_GO_BUILD_VERSION
ARG DX_RCLONE_X_CRYPTO_VERSION
ARG DX_RCLONE_X_NET_VERSION
ARG DX_RCLONE_X_IMAGE_VERSION
ARG DX_RCLONE_GRPC_VERSION

# Debian Trixie still ships an old rclone built with a vulnerable Go stdlib.
# Build the pinned rclone release with a patched Go toolchain. Verification uses
# Go's machine-readable binary metadata instead of parsing rclone's human-facing
# version report, whose formatting is not an API and must never break the image.
# IMPORTANT: do not name Docker build args RCLONE_VERSION/RCLONE_*: rclone imports
# RCLONE_* environment variables as CLI flags, and RCLONE_VERSION=v1.76.1 is
# interpreted as the boolean --version flag, which makes every rclone invocation fail.
# GOTOOLCHAIN=local forbids an implicit toolchain download.
# The Go archive SHA-256 values come from the official go.dev/dl/?mode=json
# manifest (Go 1.26.12). Never download an unchecked toolchain.
RUN set -eux; \
  case "$(dpkg --print-architecture)" in \
    amd64)   go_arch=amd64;   go_sha256=625e6b3f7170876645a980a9c5813c1bba8b3182ba2d06f002b8dcbb599b9f1f ;; \
    arm64)   go_arch=arm64;   go_sha256=f9d17b1a3568a74cf5ff519f43de64dd6b90460fb0fc875324b3df8aba991428 ;; \
    armhf)   go_arch=armv6l;  go_sha256=b74cda955e76d84e418ab126fb8f2c4deeecb182230e36e5e33851d316d9f5b7 ;; \
    i386)    go_arch=386;     go_sha256=27c90290e0dd678741bf3d517e2b7b846b1e4e1239dd6e58ac26064f7e93239a ;; \
    ppc64el) go_arch=ppc64le; go_sha256=8e4067a1923b4410b7b988850276c150d35305bc771bbab49328c53723f8b304 ;; \
    riscv64) go_arch=riscv64; go_sha256=8894082f552e989c102fff81ad206a5ee7afcd436e31fc20dbb32cdff42f7954 ;; \
    s390x)   go_arch=s390x;   go_sha256=92421d83e1b15eb3fc18cd2028aaebaff77cf22ece79e8bd6b608d584f19f4f8 ;; \
    *) echo "Unsupported Go compiler architecture" >&2; exit 1 ;; \
  esac; \
  wget -qO /tmp/go-upgrade.tar.gz "https://dl.google.com/go/go${DX_RCLONE_GO_BUILD_VERSION}.linux-${go_arch}.tar.gz"; \
  printf '%s  %s\n' "$go_sha256" /tmp/go-upgrade.tar.gz | sha256sum -c -; \
  rm -rf /usr/local/go; \
  tar -C /usr/local -xzf /tmp/go-upgrade.tar.gz; \
  rm -f /tmp/go-upgrade.tar.gz; \
  test "$(go env GOVERSION)" = "go${DX_RCLONE_GO_BUILD_VERSION}"
ENV GOTOOLCHAIN=local \
    GOSUMDB=sum.golang.org \
    GOPROXY=https://proxy.golang.org,direct \
    GODEBUG=http2client=0
RUN mkdir -p /out /src \
  && test "${DX_RCLONE_BUILD_VERSION}" = "v1.76.1" \
  && test "${DX_RCLONE_X_CRYPTO_VERSION}" = "v0.61.0" \
  && test "${DX_RCLONE_X_NET_VERSION}" = "v0.65.0" \
  && test "${DX_RCLONE_X_IMAGE_VERSION}" = "v0.47.0" \
  && test "${DX_RCLONE_GRPC_VERSION}" = "v1.86.0" \
  && test "$(go env GOVERSION)" = "go${DX_RCLONE_GO_BUILD_VERSION}"
# rclone v1.76.1 incorporates patched chi/v5 (v5.5.0), klauspost/compress (v1.20.3),
# otel/trace (v1.47.0), and x/image (v0.47.0). Overlaid with Go 1.26.12, x/net v0.65.0
# (upgrading x/crypto to v0.61.0 via MVS), and grpc v1.86.0.
# Verify the embedded module graph, not the human-facing version text.
RUN set -eux; \
  retry_go() { \
    attempt=1; \
    while ! "$@"; do \
      if [ "$attempt" -ge 5 ]; then return 1; fi; \
      sleep "$((attempt * 4))"; \
      attempt="$((attempt + 1))"; \
    done; \
  }; \
  retry_go go mod download "github.com/rclone/rclone@${DX_RCLONE_BUILD_VERSION}"; \
  rclone_src="$(go env GOMODCACHE)/github.com/rclone/rclone@${DX_RCLONE_BUILD_VERSION}"; \
  test -f "${rclone_src}/go.mod"; \
  cp -a "${rclone_src}" /src/rclone; \
  chmod -R u+w /src/rclone

WORKDIR /src/rclone

# GitHub-hosted Docker builds occasionally see transient HTTP/2 stream resets from
# proxy.golang.org/sum.golang.org. Keep checksum verification enabled, force the
# simpler HTTP/1.1 transport, and retry only network operations. The v1.76.1 tag
# brings patched chi/compress/otel/x-image modules; gRPC and x/net are forced to
# their security-fix releases as independent fail-closed floors (x/net v0.65.0 also
# advances x/crypto to v0.61.0 via MVS). The resolved graph is verified fail-closed.
RUN set -eux; \
  retry_go() { \
    attempt=1; \
    while ! "$@"; do \
      if [ "$attempt" -ge 5 ]; then return 1; fi; \
      sleep "$((attempt * 4))"; \
      attempt="$((attempt + 1))"; \
    done; \
  }; \
  retry_go go get "google.golang.org/grpc@${DX_RCLONE_GRPC_VERSION}"; \
  retry_go go get "golang.org/x/net@${DX_RCLONE_X_NET_VERSION}"; \
  retry_go go mod download all; \
  test "$(go list -m -f '{{.Version}}' golang.org/x/crypto)" = "${DX_RCLONE_X_CRYPTO_VERSION}"; \
  test "$(go list -m -f '{{.Version}}' golang.org/x/net)" = "${DX_RCLONE_X_NET_VERSION}"; \
  test "$(go list -m -f '{{.Version}}' golang.org/x/image)" = "${DX_RCLONE_X_IMAGE_VERSION}"; \
  test "$(go list -m -f '{{.Version}}' google.golang.org/grpc)" = "${DX_RCLONE_GRPC_VERSION}"; \
  go mod verify

RUN CGO_ENABLED=0 go build -trimpath \
      -ldflags "-s -X github.com/rclone/rclone/fs.Version=${DX_RCLONE_BUILD_VERSION}" \
      -o /out/rclone . \
  && test -x /out/rclone
RUN go version /out/rclone | tee /out/rclone-go-version.txt \
  && grep -F " go${DX_RCLONE_GO_BUILD_VERSION}" /out/rclone-go-version.txt >/dev/null \
  && go version -m /out/rclone > /out/rclone-buildinfo.txt \
  && grep -F "$(printf '\tdep\tgolang.org/x/crypto\t%s' "${DX_RCLONE_X_CRYPTO_VERSION}")" /out/rclone-buildinfo.txt >/dev/null \
  && grep -F "$(printf '\tdep\tgolang.org/x/net\t%s' "${DX_RCLONE_X_NET_VERSION}")" /out/rclone-buildinfo.txt >/dev/null \
  && grep -F "$(printf '\tdep\tgolang.org/x/image\t%s' "${DX_RCLONE_X_IMAGE_VERSION}")" /out/rclone-buildinfo.txt >/dev/null \
  && grep -F "$(printf '\tdep\tgoogle.golang.org/grpc\t%s' "${DX_RCLONE_GRPC_VERSION}")" /out/rclone-buildinfo.txt >/dev/null \
  && env -u RCLONE_VERSION -u RCLONE_GO_VERSION /out/rclone version > /out/rclone-version.txt \
  && printf 'rclone=%s\ngo=%s\nx-crypto=%s\nx-net=%s\nx-image=%s\ngrpc=%s\n' "${DX_RCLONE_BUILD_VERSION}" "go${DX_RCLONE_GO_BUILD_VERSION}" "${DX_RCLONE_X_CRYPTO_VERSION}" "${DX_RCLONE_X_NET_VERSION}" "${DX_RCLONE_X_IMAGE_VERSION}" "${DX_RCLONE_GRPC_VERSION}" > /out/rclone-build-manifest.txt \
  && test -s /out/rclone-buildinfo.txt \
  && test -s /out/rclone-version.txt \
  && test -s /out/rclone-build-manifest.txt

# Tesseract 5.5.3 contains the upstream fixes for the July/August 2026
# traineddata memory-safety advisories. Debian 13 currently ships 5.5.0, so
# build the signed-release commit directly and copy only the production OCR
# executable into the final image. Training, graphics, libarchive and libcurl
# support are intentionally disabled because Direct-Xfer does not use them.
FROM node:22.24.0-trixie-slim@sha256:45721e27b64d8e502e2f73c1662ecc4ec1e21da6c750402cbff7b508b4e42298 AS tesseract-builder
ARG DX_TESSERACT_BUILD_VERSION
ARG DX_TESSERACT_BUILD_COMMIT
RUN apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ca-certificates \
    cmake \
    g++ \
    git \
    libleptonica-dev \
    ninja-build \
    pkg-config \
  && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /out /src/tesseract \
  && git -C /src/tesseract init \
  && git -C /src/tesseract remote add origin https://github.com/tesseract-ocr/tesseract.git \
  && git -C /src/tesseract fetch --depth=1 origin \
       "refs/tags/${DX_TESSERACT_BUILD_VERSION}:refs/tags/${DX_TESSERACT_BUILD_VERSION}" \
  && test "$(git -C /src/tesseract cat-file -t refs/tags/${DX_TESSERACT_BUILD_VERSION})" = "tag" \
  && test "$(git -C /src/tesseract rev-parse refs/tags/${DX_TESSERACT_BUILD_VERSION}^{commit})" = "${DX_TESSERACT_BUILD_COMMIT}" \
  && git -C /src/tesseract checkout --detach "refs/tags/${DX_TESSERACT_BUILD_VERSION}^{commit}" \
  && test "$(git -C /src/tesseract rev-parse HEAD)" = "${DX_TESSERACT_BUILD_COMMIT}" \
  && test "$(cat /src/tesseract/VERSION)" = "${DX_TESSERACT_BUILD_VERSION}"
WORKDIR /src/tesseract
RUN cmake -S /src/tesseract -B /src/tesseract/build -G Ninja \
      -DCMAKE_BUILD_TYPE=Release \
      -DBUILD_SHARED_LIBS=OFF \
      -DBUILD_TRAINING_TOOLS=OFF \
      -DBUILD_TESTS=OFF \
      -DGRAPHICS_DISABLED=ON \
      -DDISABLE_ARCHIVE=ON \
      -DDISABLE_CURL=ON \
      -DOPENMP_BUILD=OFF \
      -DENABLE_NATIVE=OFF \
      -DENABLE_CCACHE=OFF \
      -DENABLE_PRECOMPILED_HEADERS=OFF \
  && cmake --build /src/tesseract/build --target tesseract --parallel "$(nproc)" \
  && cp /src/tesseract/build/bin/tesseract /out/tesseract \
  && strip /out/tesseract \
  && /out/tesseract --version | head -n 1 | grep -Fx "tesseract ${DX_TESSERACT_BUILD_VERSION}" \
  && cp /src/tesseract/LICENSE /out/tesseract-LICENSE \
  && printf 'tesseract=%s\ncommit=%s\nshared=off\ntraining=off\ngraphics=off\narchive=off\ncurl=off\n' \
       "${DX_TESSERACT_BUILD_VERSION}" "${DX_TESSERACT_BUILD_COMMIT}" \
       > /out/tesseract-build-manifest.txt

FROM node:22.24.0-trixie-slim@sha256:45721e27b64d8e502e2f73c1662ecc4ec1e21da6c750402cbff7b508b4e42298 AS dependencies

WORKDIR /app

# Production dependencies (cached layer). The lockfile is copied too so installs
# are reproducible across dev / CI / production.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

FROM node:22.24.0-trixie-slim@sha256:45721e27b64d8e502e2f73c1662ecc4ec1e21da6c750402cbff7b508b4e42298
ARG DX_RCLONE_BUILD_VERSION
ARG DX_RCLONE_GO_BUILD_VERSION
ARG DX_RCLONE_X_CRYPTO_VERSION
ARG DX_RCLONE_X_NET_VERSION
ARG DX_RCLONE_X_IMAGE_VERSION
ARG DX_RCLONE_GRPC_VERSION
ARG DX_TESSERACT_BUILD_VERSION
ARG DX_TESSERACT_BUILD_COMMIT

WORKDIR /app

COPY --from=rclone-builder /out/rclone /usr/local/bin/rclone
COPY third_party/rclone/COPYING /usr/share/doc/direct-xfer/rclone-COPYING
COPY --from=rclone-builder /out/rclone-buildinfo.txt /usr/share/doc/direct-xfer/rclone-buildinfo.txt
COPY --from=rclone-builder /out/rclone-build-manifest.txt /usr/share/doc/direct-xfer/rclone-build-manifest.txt
COPY --from=tesseract-builder /out/tesseract /usr/local/bin/tesseract
COPY --from=tesseract-builder /out/tesseract-LICENSE /usr/share/doc/direct-xfer/tesseract-LICENSE
COPY --from=tesseract-builder /out/tesseract-build-manifest.txt /usr/share/doc/direct-xfer/tesseract-build-manifest.txt

# Pull all Debian security updates before installing the OCR/PDF runtime.
# Tesseract itself is NOT installed from Debian: the final image receives the
# pinned 5.5.3 executable from tesseract-builder above. Only distro language
# data and the minimal Leptonica runtime are installed here. This avoids the
# large Cairo/Pango/ICU/curl/archive dependency set that Debian's tesseract-ocr
# binary would otherwise add. Poppler remains for pdftotext/pdftoppm only.
# npm/corepack are build tools, not runtime dependencies; removing them from the
# final image drops their global dependency tree and its avoidable CVE surface.
# Keep setup and verification in separate layers so a failed invariant is named
# explicitly in CI rather than being hidden in one very large shell command.
RUN set -eux; \
  apt-get update; \
  DEBIAN_FRONTEND=noninteractive apt-get dist-upgrade -y; \
  DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ca-certificates \
    libleptonica6 \
    poppler-utils \
    tesseract-ocr-eng \
    tesseract-ocr-fra \
    tesseract-ocr-osd \
    tesseract-ocr-spa \
    util-linux; \
  update-ca-certificates; \
  test -s /etc/ssl/certs/ca-certificates.crt

# The distro language packs only recommend Debian's tesseract binary; they must
# never pull it into this image. The actual OCR engine above is the pinned 5.5.3
# build. Resolve the tessdata directory from the installed package instead of
# relying on a distro path convention, and verify all requested languages exist.
RUN set -eux; \
  test "$(dpkg-query -W -f='${db:Status-Status}' tesseract-ocr 2>/dev/null || true)" != "installed"; \
  test "$(dpkg-query -W -f='${db:Status-Status}' libtesseract5 2>/dev/null || true)" != "installed"; \
  test "$(dpkg-query -W -f='${db:Status-Status}' perl-modules-5.40 2>/dev/null || true)" != "installed"; \
  test -z "$(find /usr/share/perl* /usr/lib -path '*/Module/Load.pm' -o -path '*/CPAN/Meta/YAML.pm' 2>/dev/null)"; \
  giflib_version="$(dpkg-query -W -f='${Version}' libgif7)"; \
  dpkg --compare-versions "$giflib_version" ge '5.2.2-1+deb13u1'; \
  mkdir -p /usr/share/doc/direct-xfer; \
  dpkg-query -W -f='${Package}\t${Version}\n' \
    ca-certificates libgif7 libleptonica6 libnss3 poppler-utils util-linux \
    > /usr/share/doc/direct-xfer/os-packages.tsv; \
  tessdata_eng="$(dpkg-query -L tesseract-ocr-eng | awk '/\/eng[.]traineddata$/{print; exit}')"; \
  test -n "$tessdata_eng"; \
  tessdata_dir="$(dirname "$tessdata_eng")"; \
  test -d "$tessdata_dir"; \
  for lang in eng fra osd spa; do test -s "$tessdata_dir/$lang.traineddata"; done; \
  printf '%s\n' "$tessdata_dir" > /usr/share/doc/direct-xfer/tessdata-dir.txt; \
  test "$tessdata_dir" = /usr/share/tesseract-ocr/5/tessdata

# TESSDATA_PREFIX must point to the directory that directly contains the
# traineddata files. Debian installs those files in /usr/share/tesseract-ocr/5/tessdata;
# using its parent makes the custom Tesseract 5.5.3 binary report no languages.
RUN set -eux; \
  rm -f /usr/bin/pdfattach /usr/bin/pdfdetach /usr/bin/pdffonts /usr/bin/pdfimages \
    /usr/bin/pdfinfo /usr/bin/pdfseparate /usr/bin/pdfsig /usr/bin/pdftocairo /usr/bin/pdfunite \
    /usr/bin/text2image; \
  for unused in pdfattach pdfdetach pdffonts pdfimages pdfinfo pdfseparate pdfsig pdftocairo pdfunite text2image; do test ! -e "/usr/bin/$unused"; done; \
  TESSDATA_PREFIX=/usr/share/tesseract-ocr/5/tessdata tesseract --version | head -n 1 | grep -Fx "tesseract ${DX_TESSERACT_BUILD_VERSION}"; \
  for lang in eng fra osd spa; do TESSDATA_PREFIX=/usr/share/tesseract-ocr/5/tessdata tesseract --list-langs 2>/dev/null | grep -Fx "$lang" >/dev/null; done; \
  pdftotext -v >/dev/null 2>&1; \
  pdftoppm -v >/dev/null 2>&1; \
  setpriv --version >/dev/null; \
  env -u RCLONE_VERSION -u RCLONE_GO_VERSION rclone version > /usr/share/doc/direct-xfer/rclone-version.txt; \
  test -s /usr/share/doc/direct-xfer/rclone-version.txt; \
  grep -Fx "rclone=${DX_RCLONE_BUILD_VERSION}" /usr/share/doc/direct-xfer/rclone-build-manifest.txt >/dev/null; \
  grep -Fx "go=go${DX_RCLONE_GO_BUILD_VERSION}" /usr/share/doc/direct-xfer/rclone-build-manifest.txt >/dev/null; \
  grep -Fx "x-crypto=${DX_RCLONE_X_CRYPTO_VERSION}" /usr/share/doc/direct-xfer/rclone-build-manifest.txt >/dev/null; \
  grep -Fx "x-net=${DX_RCLONE_X_NET_VERSION}" /usr/share/doc/direct-xfer/rclone-build-manifest.txt >/dev/null; \
  grep -Fx "x-image=${DX_RCLONE_X_IMAGE_VERSION}" /usr/share/doc/direct-xfer/rclone-build-manifest.txt >/dev/null; \
  grep -Fx "grpc=${DX_RCLONE_GRPC_VERSION}" /usr/share/doc/direct-xfer/rclone-build-manifest.txt >/dev/null; \
  grep -Fx "tesseract=${DX_TESSERACT_BUILD_VERSION}" /usr/share/doc/direct-xfer/tesseract-build-manifest.txt >/dev/null; \
  grep -Fx "commit=${DX_TESSERACT_BUILD_COMMIT}" /usr/share/doc/direct-xfer/tesseract-build-manifest.txt >/dev/null; \
  test -s /usr/share/doc/direct-xfer/rclone-COPYING; \
  test -s /usr/share/doc/direct-xfer/rclone-buildinfo.txt; \
  test -s /usr/share/doc/direct-xfer/tesseract-LICENSE

RUN set -eux; \
  rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack; \
  rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    /usr/local/bin/pnpm /usr/local/bin/yarn; \
  apt-get clean; \
  rm -rf /var/lib/apt/lists/*

COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json package-lock.json ./

# Application code: a single server file + the web interface + the companion PWA
COPY server.js ./
COPY lib ./lib
COPY scripts ./scripts
COPY public ./public
COPY pwa ./pwa
COPY security/openvex.json /usr/share/doc/direct-xfer/openvex.json

# /host        = host filesystem, mounted read-only (/:/host:ro)
# /data        = persistence (shares, history, password)
# /Images      = managed Full, Mini, Micro and revoked-image previews
# /Direct-Xfer = received files (reception links), to mount as WRITABLE
ENV HOST_ROOT=/host \
    DATA_DIR=/data \
    IMAGES_DIR=/Images \
    INBOX_DIR=/Direct-Xfer \
    TESSDATA_PREFIX=/usr/share/tesseract-ocr/5/tessdata \
    PORT=55750 \
    NODE_ENV=production
VOLUME ["/data", "/Images"]
EXPOSE 55750

# Entrypoint: makes /data, /Images and the reception folder writable by the runtime user,
# then drops root privileges. Honors the PUID/PGID convention (Unraid / LinuxServer)
# so the container can run as the user that owns the host volumes — otherwise the
# history and admin password would not persist. Defaults to 'node' (1000:1000) for
# backward compatibility. On Unraid, set PUID=99 and PGID=100 (nobody:users).
RUN printf '%s\n' \
  '#!/bin/sh' \
  'set -e' \
  'PUID="${PUID:-1000}"' \
  'PGID="${PGID:-1000}"' \
  'validate_id() {' \
  '  label="$1"' \
  '  value="$2"' \
  '  case "$value" in' \
  '    ""|0|0*|*[!0-9]*)' \
  '      echo "ERROR: $label must be a canonical decimal id between 1 and 4294967294." >&2' \
  '      exit 1' \
  '      ;;' \
  '  esac' \
  '  if [ "${#value}" -gt 10 ] || { [ "${#value}" -eq 10 ] && [ "$value" -gt 4294967294 ]; }; then' \
  '    echo "ERROR: $label must be a canonical decimal id between 1 and 4294967294." >&2' \
  '    exit 1' \
  '  fi' \
  '}' \
  'validate_id PUID "$PUID"' \
  'validate_id PGID "$PGID"' \
  'if [ "$(id -u)" = "0" ]; then' \
  '  mkdir -p -- "$DATA_DIR" "$IMAGES_DIR" "$INBOX_DIR" 2>/dev/null || true' \
  '  chown -R -- "$PUID:$PGID" "$DATA_DIR" 2>/dev/null || true' \
  '  chown -R -- "$PUID:$PGID" "$IMAGES_DIR" 2>/dev/null || true' \
  '  chown -- "$PUID:$PGID" "$INBOX_DIR" 2>/dev/null || true' \
  '  exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups --no-new-privs --bounding-set=-all -- "$@"' \
  'fi' \
  'exec "$@"' \
  > /usr/local/bin/docker-entrypoint.sh \
  && chmod 0755 /usr/local/bin/docker-entrypoint.sh

# Probes the public /healthz liveness endpoint (always 200 when the server is
# healthy) and requires a real 200 — so an internal error / misroute fails the check.
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "require('http').get('http://127.0.0.1:'+(process.env.PORT||55750)+'/healthz',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

# NOTE for scanners: no static `USER` here on purpose. The container must start
# as root ONLY to chown the bind-mounted /data, /Images and /Direct-Xfer volumes (see the
# entrypoint script above), then immediately re-execs the actual process as the
# unprivileged runtime UID/GID via setpriv. IDs are validated before any root-owned
# filesystem operation, supplementary groups/capabilities are cleared, and no-new-privs
# is set before `node server.js` starts — a static USER directive would break the chown step on
# fresh/host-owned bind mounts. Verified at runtime: `docker exec <container> id`
# reports uid=1000(node).
# nosemgrep: dockerfile.security.missing-user-entrypoint.missing-user-entrypoint
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
# nosemgrep: dockerfile.security.missing-user.missing-user
CMD ["node", "server.js"]
