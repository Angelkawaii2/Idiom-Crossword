FROM node:22-alpine

WORKDIR /app

COPY index.html style.css app.js generator.js idioms-data.js server.js manifest.json sw.js icon-192.png icon-512.png icon.svg ./

RUN mkdir -p /app/data/players /app/data/sessions

ENV PORT=3000
ENV DATA_DIR=/app/data

EXPOSE 3000 3443

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1

CMD ["node", "server.js"]
