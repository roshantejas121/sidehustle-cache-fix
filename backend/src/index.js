require('dotenv').config();

const { PrismaClient } = require('@prisma/client');
const { createApp } = require('./app');
const { TTLCache } = require('./services/cache.service');

const prisma = new PrismaClient();
const cache = new TTLCache({
  ttlMs: Number(process.env.CACHE_TTL_MS) || 60_000,
});
const app = createApp({
  prisma,
  cache,
  frontendOrigin: process.env.FRONTEND_ORIGIN,
});

const PORT = Number(process.env.PORT) || 5000;
const server = app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});

async function shutdown(signal) {
  console.log(`${signal} received; shutting down gracefully`);
  server.close(async () => {
    cache.dispose();
    await prisma.$disconnect();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

module.exports = { app, cache, prisma, server };
