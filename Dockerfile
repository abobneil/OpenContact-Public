FROM node:22.24.0-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN apk add --no-cache tar && npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM postgres:17.12-alpine3.23@sha256:57a828ad76b719bbed499fc30f71754bbe37d78c8c4c990a1a2096380b8d7ca5 AS tools

# Keep the runtime shell-free. Only the PostgreSQL dump client is needed.
FROM alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e AS runtime
RUN mkdir -p /runtime/etc/apk /runtime/tmp && chmod 1777 /runtime/tmp \
    && cp -r /etc/apk/* /runtime/etc/apk/ \
    && apk add --root /runtime --initdb --no-scripts --no-cache ca-certificates-bundle openssl libstdc++ libpq zstd-libs lz4-libs zlib \
    && cp /etc/alpine-release /runtime/etc/ && cp -L /etc/os-release /runtime/etc/os-release \
    && printf 'opencontact:x:10001:10001:OpenContact:/nonexistent:/sbin/nologin\n' > /runtime/etc/passwd \
    && printf 'opencontact:x:10001:\n' > /runtime/etc/group

COPY --from=tools /usr/local/bin/pg_dump /runtime/usr/local/bin/pg_dump
RUN mkdir -p /runtime/var/lib/opencontact/backups \
    && chown 10001:10001 /runtime/var/lib/opencontact/backups \
    && chmod 0700 /runtime/var/lib/opencontact/backups \
    && chroot /runtime /usr/local/bin/pg_dump --version

FROM scratch
COPY --from=runtime /runtime/ /
COPY --from=build /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/public ./public
COPY --from=build /app/server ./server
COPY --from=build /app/scripts/check-tunnel.js ./scripts/
COPY --from=build /app/package.json /app/LICENSE ./
ENV NODE_ENV=production OC_BACKUP_DIR=/var/lib/opencontact/backups
USER 10001:10001
EXPOSE 3000
CMD ["node","server/main.js"]
