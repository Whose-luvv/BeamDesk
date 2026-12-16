FROM node:24-alpine
WORKDIR /srv
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --omit=optional --ignore-scripts
COPY server server
COPY app/ui app/ui
COPY app/icon.png app/
RUN mkdir /data && chown node /data
USER node
ENV PORT=8420 DATA_FILE=/data/devices.json DOWNLOADS_DIR=/downloads
EXPOSE 8420
CMD ["node", "server/index.js"]
