FROM node:22.24.0-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN apk add --no-cache tar && npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

# Install only runtime libraries and the CLI used for local key generation.
FROM alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e AS runtime
RUN mkdir -p /runtime/etc/apk /runtime/tmp && chmod 1777 /runtime/tmp \
    && cp -r /etc/apk/* /runtime/etc/apk/ \
    && apk add --root /runtime --initdb --no-scripts --no-cache ca-certificates-bundle openssl libstdc++ \
    && cp /etc/alpine-release /runtime/etc/ && cp -L /etc/os-release /runtime/etc/os-release \
    && printf 'opencontact:x:10001:10001:OpenContact:/nonexistent:/sbin/nologin\n' > /runtime/etc/passwd \
    && printf 'opencontact:x:10001:\n' > /runtime/etc/group

FROM scratch
COPY --from=runtime /runtime/ /
COPY --from=build /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/public ./public
COPY --from=build /app/server ./server
COPY --from=build /app/scripts/check-tunnel.js ./scripts/
COPY --from=build /app/package.json /app/LICENSE ./
ENV NODE_ENV=production
USER 10001:10001
EXPOSE 3000
CMD ["node","server/main.js"]
