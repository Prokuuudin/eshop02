# Off-host release worker: Ubuntu 24.04 and the Node.js version of the Plesk host.
# Build and run it with scripts/plesk/build-worker.mjs; no container stays running.
FROM ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391

ARG NODE_VERSION=24.24.0
ARG NODE_SHA256=e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17

RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates curl git xz-utils \
 && curl -fsSLo /tmp/node.tar.xz "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" \
 && echo "${NODE_SHA256}  /tmp/node.tar.xz" | sha256sum -c - \
 && tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1 --no-same-owner \
 && rm -f /tmp/node.tar.xz \
 && apt-get purge -y curl xz-utils && apt-get autoremove -y && rm -rf /var/lib/apt/lists/* \
 && useradd --create-home --uid 1001 --shell /bin/bash builder \
 && install -d -m 0700 -o builder -g builder /home/builder/.npm \
 && node --version && flock --version >/dev/null && timeout --version >/dev/null

COPY --chmod=0755 build-release.sh /usr/local/bin/hairshop-build-release
USER builder
WORKDIR /home/builder
ENTRYPOINT ["/usr/local/bin/hairshop-build-release"]
