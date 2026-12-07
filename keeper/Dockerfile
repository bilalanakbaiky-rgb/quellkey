FROM node:20-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY keeper.js ./
# state file lives in /data so it survives restarts: docker run -v quellkey-keeper:/data --env-file .env ...
ENV STATE_FILE=/data/state.json
VOLUME /data
USER node
CMD ["node", "keeper.js"]
