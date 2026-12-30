FROM node:22.24.0-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400
WORKDIR /app
COPY --chown=node:node server.js ./server.js
RUN install -d -o node -g node -m 0700 /data
ENV NODE_ENV=production DIRECT_XFER_OAUTH_BROKER_DATA_DIR=/data
VOLUME ["/data"]
EXPOSE 55810
USER node
CMD ["node", "server.js"]
