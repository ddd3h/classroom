FROM node:22-slim
WORKDIR /app
COPY package.json server.js ./
COPY lib ./lib
COPY public ./public
ENV HOST=0.0.0.0 PORT=8787 DATA_DIR=/data \
    CLIENT_SECRET_PATH=/secrets/client_secret.json TOKEN_PATH=/secrets/token.json
VOLUME ["/data", "/secrets"]
EXPOSE 8787
USER node
CMD ["node", "server.js"]
