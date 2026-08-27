const express = require('express');
const cors = require('cors');
const {
  CACHE_KEYS,
  TTLCache,
  invalidateTaskAndList,
} = require('./services/cache.service');

class AppError extends Error {
  constructor(message, statusCode = 500) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
  }
}

const asyncHandler = (handler) => (req, res, next) => {
  Promise.resolve(handler(req, res, next)).catch(next);
};

function parseTaskId(rawId) {
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError('Task id must be a positive integer', 400);
  }
  return id;
}

function validateTaskInput(body, { partial = false } = {}) {
  const { title, description, price } = body ?? {};
  const errors = [];

  if (!partial || title !== undefined) {
    if (typeof title !== 'string' || title.trim().length === 0) {
      errors.push('title is required');
    }
  }
  if (!partial || description !== undefined) {
    if (typeof description !== 'string' || description.trim().length === 0) {
      errors.push('description is required');
    }
  }
  if (!partial || price !== undefined) {
    const numericPrice = typeof price === 'number' ? price : Number(price);
    if (price === '' || !Number.isFinite(numericPrice) || numericPrice < 0) {
      errors.push('price must be a non-negative number');
    }
  }

  if (errors.length > 0) {
    throw new AppError(`Invalid task input: ${errors.join(', ')}`, 400);
  }

  const data = {};
  if (title !== undefined) data.title = title.trim();
  if (description !== undefined) data.description = description.trim();
  if (price !== undefined) data.price = Number(price);
  return data;
}

function mapDatabaseError(error) {
  if (error?.code === 'P2025') {
    return new AppError('Task not found', 404);
  }
  if (error?.code === 'P2002') {
    return new AppError('A task with the supplied unique value already exists', 409);
  }
  return error;
}

function createApp({ prisma, cache = new TTLCache(), frontendOrigin = process.env.FRONTEND_ORIGIN } = {}) {
  if (!prisma) {
    throw new TypeError('A Prisma client is required');
  }

  const app = express();
  app.use(cors({ origin: frontendOrigin || true }));
  app.use(express.json());

  app.get('/health', (req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  app.get('/tasks', asyncHandler(async (req, res) => {
    const cachedTasks = cache.get(CACHE_KEYS.list);
    if (cachedTasks !== undefined) {
      res.set('X-Cache', 'HIT');
      return res.status(200).json(cachedTasks);
    }

    const tasks = await prisma.task.findMany({ orderBy: { createdAt: 'desc' } });
    cache.set(CACHE_KEYS.list, tasks);
    res.set('X-Cache', 'MISS');
    return res.status(200).json(tasks);
  }));

  app.get('/tasks/:id', asyncHandler(async (req, res) => {
    const id = parseTaskId(req.params.id);
    const cacheKey = CACHE_KEYS.task(id);
    const cachedTask = cache.get(cacheKey);
    if (cachedTask !== undefined) {
      res.set('X-Cache', 'HIT');
      return res.status(200).json(cachedTask);
    }

    const task = await prisma.task.findUnique({ where: { id } });
    if (!task) {
      throw new AppError('Task not found', 404);
    }

    cache.set(cacheKey, task);
    res.set('X-Cache', 'MISS');
    return res.status(200).json(task);
  }));

  app.post('/tasks', asyncHandler(async (req, res) => {
    const data = validateTaskInput(req.body);
    const newTask = await prisma.task.create({ data });
    cache.delete(CACHE_KEYS.list);
    return res.status(201).json(newTask);
  }));

  const updateTask = asyncHandler(async (req, res) => {
    const id = parseTaskId(req.params.id);
    const data = validateTaskInput(req.body, { partial: true });
    if (Object.keys(data).length === 0) {
      throw new AppError('At least one task field is required', 400);
    }

    const updatedTask = await prisma.task.update({ where: { id }, data });
    invalidateTaskAndList(cache, id);
    cache.set(CACHE_KEYS.task(id), updatedTask);
    return res.status(200).json(updatedTask);
  });

  app.put('/tasks/:id', updateTask);
  app.patch('/tasks/:id', updateTask);

  app.delete('/tasks/:id', asyncHandler(async (req, res) => {
    const id = parseTaskId(req.params.id);
    await prisma.task.delete({ where: { id } });
    invalidateTaskAndList(cache, id);
    return res.status(204).send();
  }));

  app.use((req, res, next) => {
    next(new AppError(`Route not found: ${req.method} ${req.originalUrl}`, 404));
  });

  app.use((error, req, res, next) => {
    const mappedError = mapDatabaseError(error);
    const statusCode = mappedError.statusCode && mappedError.statusCode >= 400
      ? mappedError.statusCode
      : 500;

    if (statusCode >= 500) {
      console.error('Unhandled request error', error);
    }

    return res.status(statusCode).json({
      error: statusCode >= 500 ? 'Internal server error' : mappedError.message,
    });
  });

  return app;
}

module.exports = {
  AppError,
  createApp,
  mapDatabaseError,
  parseTaskId,
  validateTaskInput,
};
