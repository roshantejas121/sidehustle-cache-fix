const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { TTLCache, CACHE_KEYS } = require('../src/services/cache.service');

function createFakePrisma(initialTasks = []) {
  let tasks = initialTasks.map((task) => ({ ...task }));
  let nextId = tasks.reduce((max, task) => Math.max(max, task.id), 0) + 1;
  const calls = { findMany: 0, findUnique: 0, create: 0, update: 0, delete: 0 };

  return {
    calls,
    task: {
      async findMany() {
        calls.findMany += 1;
        return tasks.map((task) => ({ ...task }));
      },
      async findUnique({ where: { id } }) {
        calls.findUnique += 1;
        const task = tasks.find((candidate) => candidate.id === id);
        return task ? { ...task } : null;
      },
      async create({ data }) {
        calls.create += 1;
        const task = { id: nextId++, ...data, createdAt: new Date().toISOString() };
        tasks.push(task);
        return { ...task };
      },
      async update({ where: { id }, data }) {
        calls.update += 1;
        const index = tasks.findIndex((task) => task.id === id);
        if (index === -1) {
          const error = new Error('Record not found');
          error.code = 'P2025';
          throw error;
        }
        tasks[index] = { ...tasks[index], ...data };
        return { ...tasks[index] };
      },
      async delete({ where: { id } }) {
        calls.delete += 1;
        const index = tasks.findIndex((task) => task.id === id);
        if (index === -1) {
          const error = new Error('Record not found');
          error.code = 'P2025';
          throw error;
        }
        tasks.splice(index, 1);
      },
    },
  };
}

async function withServer(callback, options = {}) {
  const fakePrisma = options.prisma || createFakePrisma(options.tasks);
  const cache = options.cache || new TTLCache({ ttlMs: 1000 });
  const app = createApp({ prisma: fakePrisma, cache, frontendOrigin: 'http://localhost:5173' });
  const server = app.listen(0);
  try {
    const address = server.address();
    await callback(`http://127.0.0.1:${address.port}`, { prisma: fakePrisma, cache });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    cache.dispose();
  }
}

test('TTLCache expires entries and refuses null values', async () => {
  const cache = new TTLCache({ ttlMs: 20, cleanupIntervalMs: 10 });
  assert.equal(cache.set('empty', null), false);
  assert.equal(cache.get('empty'), undefined);
  cache.set('value', { ok: true });
  assert.deepEqual(cache.get('value'), { ok: true });
  await new Promise((resolve) => setTimeout(resolve, 35));
  assert.equal(cache.get('value'), undefined);
  cache.dispose();
});

test('task list is cached with a namespaced key and create invalidates it', async () => {
  await withServer(async (baseUrl, { prisma, cache }) => {
    const first = await fetch(`${baseUrl}/tasks`);
    const second = await fetch(`${baseUrl}/tasks`);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('x-cache'), 'MISS');
    assert.equal(second.headers.get('x-cache'), 'HIT');
    assert.equal(prisma.calls.findMany, 1);
    assert.ok(cache.get(CACHE_KEYS.list));

    const created = await fetch(`${baseUrl}/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Tutor', description: 'Help with calculus', price: 25 }),
    });
    assert.equal(created.status, 201);
    assert.equal(cache.get(CACHE_KEYS.list), undefined);

    const afterCreate = await fetch(`${baseUrl}/tasks`);
    assert.equal(afterCreate.status, 200);
    assert.equal(afterCreate.headers.get('x-cache'), 'MISS');
    assert.equal((await afterCreate.json()).length, 2);
    assert.equal(prisma.calls.findMany, 2);
  }, { tasks: [{ id: 1, title: 'Design', description: 'Logo', price: 50 }] });
});

test('detail cache is isolated, missing tasks return 404, and delete invalidates list/detail', async () => {
  await withServer(async (baseUrl, { prisma, cache }) => {
    const detail = await fetch(`${baseUrl}/tasks/1`);
    assert.equal(detail.status, 200);
    assert.equal(detail.headers.get('x-cache'), 'MISS');

    const cachedDetail = await fetch(`${baseUrl}/tasks/1`);
    assert.equal(cachedDetail.headers.get('x-cache'), 'HIT');
    assert.equal(prisma.calls.findUnique, 1);

    const missing = await fetch(`${baseUrl}/tasks/999`);
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: 'Task not found' });
    assert.equal(cache.get(CACHE_KEYS.task(999)), undefined);

    await fetch(`${baseUrl}/tasks`);
    const deleted = await fetch(`${baseUrl}/tasks/1`, { method: 'DELETE' });
    assert.equal(deleted.status, 204);
    assert.equal(await deleted.text(), '');
    assert.equal(cache.get(CACHE_KEYS.task(1)), undefined);
    assert.equal(cache.get(CACHE_KEYS.list), undefined);
    assert.equal(prisma.calls.delete, 1);
  }, { tasks: [{ id: 1, title: 'Design', description: 'Logo', price: 50 }] });
});

test('invalid input is rejected before the database is touched and updates refresh detail cache', async () => {
  await withServer(async (baseUrl, { prisma, cache }) => {
    const invalid = await fetch(`${baseUrl}/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '', description: 'Missing title', price: 'not-a-number' }),
    });
    assert.equal(invalid.status, 400);
    assert.equal(prisma.calls.create, 0);

    await fetch(`${baseUrl}/tasks/1`);
    const updated = await fetch(`${baseUrl}/tasks/1`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Updated title' }),
    });
    assert.equal(updated.status, 200);
    assert.equal((await updated.json()).title, 'Updated title');
    assert.equal(cache.get(CACHE_KEYS.task(1)).title, 'Updated title');
    assert.equal(cache.get(CACHE_KEYS.list), undefined);
  }, { tasks: [{ id: 1, title: 'Design', description: 'Logo', price: 50 }] });
});
