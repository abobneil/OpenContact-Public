#!/usr/bin/env bash
# Bundle the exact release images for hosts without registry access.
set -euo pipefail
: "${VERSION:?}" "${IMAGE:?}"
name="opencontact-$VERSION"
archive="$name-production-linux-amd64.tar.gz"
out="dist/$name"
mkdir -p dist
mkdir "$out"
mkdir "$out"/{images,scripts}
cp -r docs LICENSE SECURITY.md "$out/"
cp scripts/install.sh "$out/"
cp scripts/{init.sh,quarantine.sql} "$out/scripts/"
cp compose.registry.yaml "$out/"
sed -e "s/\${OPENCONTACT_VERSION:-latest}/$VERSION/" \
    -e "s/\${OPENCONTACT_DB_TAG:-postgres-17}/postgres-17-$VERSION/" \
    -e '/^    image: /a\    pull_policy: never' compose.registry.yaml > "$out/compose.yaml"
docker save "$IMAGE:$VERSION" "$IMAGE:postgres-17-$VERSION" | gzip -1 >"$out/images/opencontact.tar.gz"
(cd "$out" && find . -type f ! -name SHA256SUMS -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > SHA256SUMS)
cd dist
tar --owner=0 --group=0 -cf - "$name" | gzip -1 > "$archive"
sha256sum "$archive" > "$archive.sha256"
