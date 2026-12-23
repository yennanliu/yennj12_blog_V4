---
title: "Express.js Best Practices: Building Production-Ready Node.js Backend Applications"
date: 2025-11-30T11:00:00Z
draft: false
description: "Structure a production Express.js API in TypeScript: config, middleware pipelines, routing, service layers, error handling, security, testing and deployment."
categories: ["all", "engineering"]
tags: ["Node.js", "Backend", "REST API", "Security", "Best Practices", "JavaScript", "TypeScript"]
authors: ["yen"]
readTime: "29 min"
---

## 🎯 Introduction

Express.js is one of the most widely used web frameworks for Node.js. Its minimalist, unopinionated design provides flexibility, but also requires developers to make crucial architectural decisions to build production-ready applications.

This comprehensive guide explores Express.js best practices across multiple dimensions:

- **Project Setup & Configuration**: Optimal structure and environment management
- **Middleware Architecture**: Building reusable, maintainable middleware pipelines
- **Routing Best Practices**: Organizing routes for scalability
- **Error Handling**: Robust error management strategies
- **Security**: Protecting against common vulnerabilities
- **Performance Optimization**: Making your Express app fast and efficient
- **Testing**: Ensuring reliability through comprehensive testing
- **Deployment**: Production-ready deployment strategies

The example is one application: a user API on Express 4 with MongoDB (through Mongoose) and Redis. File names in the code blocks match the project tree below.

> 💡 **Core Philosophy**: "Express.js provides the foundation—your architecture decisions determine whether you build a maintainable, scalable application or a tangled mess of code"

## 📦 Project Setup and Structure

### 🏗️ Recommended Project Structure

```
express-api/
├── src/
│   ├── config/              # Configuration files
│   │   ├── database.ts
│   │   ├── redis.ts
│   │   └── logger.ts
│   ├── middleware/          # Custom middleware
│   │   ├── auth.ts
│   │   ├── cache.ts
│   │   ├── errorHandler.ts
│   │   ├── requestLogger.ts
│   │   └── validation.ts
│   ├── routes/              # Route definitions
│   │   ├── index.ts
│   │   ├── users.ts
│   │   ├── auth.ts
│   │   └── health.ts
│   ├── controllers/         # Request handlers
│   │   └── userController.ts
│   ├── services/            # Business logic
│   │   ├── userService.ts
│   │   └── authService.ts
│   ├── models/              # Data models
│   │   └── User.ts
│   ├── utils/               # Utility functions
│   │   ├── validation.ts
│   │   └── errors.ts
│   ├── tests/               # Test files
│   │   ├── setup.ts
│   │   ├── unit/
│   │   └── integration/
│   ├── app.ts               # Express app setup
│   └── server.ts            # Server entry point
├── .env.example             # Environment variables template
├── .env                     # Local environment (gitignored)
├── eslint.config.mjs        # ESLint configuration
├── .prettierrc              # Prettier configuration
├── tsconfig.json            # TypeScript configuration
├── package.json
└── README.md
```

### 🎨 Project Architecture Flow

```mermaid
graph TD
    A[Client Request] --> B[Global Middleware]
    B --> E[Router]
    E --> C[Authentication Middleware]
    C --> D[Validation Middleware]
    D --> F[Controller]
    F --> G[Service Layer]
    G --> H[Data Layer/Models]
    H --> I[Database]
    G --> J[External APIs]
    F --> M[Client Response]
    F -->|error| L[Error Handler Middleware]
    L --> M

    style A fill:#ff6b6b
    style E fill:#4ecdc4
    style G fill:#feca57
    style I fill:#95e1d3
    style M fill:#74b9ff
```

## ⚙️ Configuration Best Practices

### 🔧 Environment Configuration

```typescript
// src/config/index.ts
import dotenv from 'dotenv';

// Reads .env from the working directory. Variables that are already set win,
// so a container's environment is never overwritten.
dotenv.config({ quiet: true });

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function integer(name: string, fallback: number): number {
  const value = Number(process.env[name] || fallback);
  if (!Number.isInteger(value)) {
    throw new Error(`Environment variable ${name} must be an integer`);
  }
  return value;
}

const jwtSecret = required('JWT_SECRET');
if (jwtSecret.length < 32) {
  throw new Error('JWT_SECRET must be at least 32 characters long');
}

// ✅ GOOD: Everything is read and checked once, at startup
const config = {
  env: process.env.NODE_ENV || 'development',
  port: integer('PORT', 3000),
  // Number of reverse proxies in front of the app; needed for the real client IP
  trustProxy: integer('TRUST_PROXY', 0),
  mongoUri: required('MONGODB_URI'),
  jwt: {
    secret: jwtSecret,
    expiresInSeconds: integer('JWT_EXPIRES_IN_SECONDS', 3600)
  },
  redis: {
    host: process.env.REDIS_HOST || 'localhost',
    port: integer('REDIS_PORT', 6379),
    password: process.env.REDIS_PASSWORD || undefined
  },
  cors: {
    // An explicit list. Never reflect the request's Origin header back.
    origin: (process.env.CORS_ORIGIN || 'http://localhost:3000').split(',')
  },
  rateLimit: {
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 100 // limit each IP to 100 requests per windowMs
  }
};

export default config;
```

### 📝 Environment Variables Template

```bash
# .env.example
# Server
NODE_ENV=development
PORT=3000
TRUST_PROXY=0

# Database
MONGODB_URI=mongodb://localhost:27017/myapp

# JWT: generate with `openssl rand -hex 32`; use a different one per environment
JWT_SECRET=
JWT_EXPIRES_IN_SECONDS=3600

# Redis
REDIS_HOST=localhost
REDIS_PORT=6379
REDIS_PASSWORD=

# CORS
CORS_ORIGIN=http://localhost:3000,http://localhost:3001

# Logging
LOG_LEVEL=info
```

### 🗄️ Database and Redis Connections

```typescript
// src/config/database.ts
import mongoose from 'mongoose';
import config from './index';

// Wraps query operators such as {"$gt": ""} that arrive inside a filter value
// in $eq, so they are compared as data instead of being executed
mongoose.set('sanitizeFilter', true);

export async function connectDatabase(): Promise<void> {
  await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 5000 });
}

export async function disconnectDatabase(): Promise<void> {
  await mongoose.disconnect();
}

export function isDatabaseReady(): boolean {
  return mongoose.connection.readyState === mongoose.ConnectionStates.connected;
}
```

```typescript
// src/config/redis.ts
import Redis from 'ioredis';
import config from './index';
import logger from './logger';

// lazyConnect: importing this file (for example in a test) opens no connection
export const redis = new Redis({ ...config.redis, lazyConnect: true, maxRetriesPerRequest: 1 });

redis.on('error', (error) => logger.error('Redis error', error));

export async function connectRedis(): Promise<void> {
  await redis.connect();
}

export async function disconnectRedis(): Promise<void> {
  await redis.quit();
}

export function isRedisReady(): boolean {
  return redis.status === 'ready';
}
```

## 🚀 Application Setup

### ✅ Main Application File (app.ts)

```typescript
// src/app.ts
import express, { Application } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import compression from 'compression';
import morgan from 'morgan';
import { rateLimit } from 'express-rate-limit';

import config from './config';
import routes from './routes';
import healthRoutes from './routes/health';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import logger from './config/logger';

// ✅ GOOD: Separate app creation from server startup
export function createApp(): Application {
  const app = express();
  app.set('trust proxy', config.trustProxy);

  // Before the rate limiter, so that probes are never limited
  app.use(healthRoutes);

  // Security middleware
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        scriptSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'https:'],
      },
    },
  }));

  // CORS configuration
  app.use(cors(config.cors));

  // Compression middleware
  app.use(compression());

  // Request logging
  if (config.env === 'development') {
    app.use(morgan('dev'));
  } else {
    app.use(morgan('combined', {
      stream: {
        write: (message: string) => logger.info(message.trim())
      }
    }));
  }

  // Rate limiting, before body parsing: a rejected request is never parsed.
  // Counts are kept in memory, per process; with several instances use a
  // shared store such as rate-limit-redis.
  app.use('/api/', rateLimit({
    windowMs: config.rateLimit.windowMs,
    max: config.rateLimit.max,
    message: { status: 'error', message: 'Too many requests, please try again later.' },
    standardHeaders: true,
    legacyHeaders: false,
  }));

  // Body parsing middleware. Keep the limit small: it bounds what an
  // unauthenticated caller can make you hold in memory.
  app.use(express.json({ limit: '100kb' }));

  // API routes
  app.use('/api/v1', routes);

  // 404 handler
  app.use(notFoundHandler);

  // Global error handler (must be last)
  app.use(errorHandler);

  return app;
}
```

### 🎯 Server Entry Point (server.ts)

`server.close()` stops accepting new connections and calls back once the running requests have finished. Only then is it safe to close the database. The timer is the safety net: an orchestrator such as Kubernetes kills the process anyway after its own grace period (30 seconds by default).

```typescript
// src/server.ts
import { createApp } from './app';
import config from './config';
import logger from './config/logger';
import { connectDatabase, disconnectDatabase } from './config/database';
import { connectRedis, disconnectRedis } from './config/redis';

// ✅ GOOD: Graceful startup with error handling
async function startServer(): Promise<void> {
  try {
    // Connect to database
    await connectDatabase();
    logger.info('Database connected successfully');

    // Connect to Redis
    await connectRedis();
    logger.info('Redis connected successfully');

    // Create Express app
    const app = createApp();

    // Start server
    const server = app.listen(config.port, () => {
      logger.info(`Server running on port ${config.port} in ${config.env} mode`);
    });

    // Graceful shutdown
    let shuttingDown = false;
    const shutdown = async (reason: string, exitCode: number): Promise<void> => {
      if (shuttingDown) return;
      shuttingDown = true;
      logger.info(`${reason}: shutting down`);

      // Give up if draining takes too long
      setTimeout(() => process.exit(1), 10_000).unref();

      try {
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        });
        await disconnectDatabase();
        await disconnectRedis();
        process.exit(exitCode);
      } catch (error) {
        logger.error('Shutdown failed', error);
        process.exit(1);
      }
    };

    process.on('SIGTERM', () => void shutdown('SIGTERM', 0));
    process.on('SIGINT', () => void shutdown('SIGINT', 0));

    // After either of these the process is in an unknown state. Exit non-zero
    // so that the supervisor restarts it.
    process.on('unhandledRejection', (reason) => {
      logger.error('Unhandled rejection', reason);
      void shutdown('unhandledRejection', 1);
    });
    process.on('uncaughtException', (error) => {
      logger.error('Uncaught exception', error);
      void shutdown('uncaughtException', 1);
    });

  } catch (error) {
    logger.error('Failed to start server', error);
    process.exit(1);
  }
}

void startServer();
```

## 🛣️ Routing Best Practices

### ✅ Route Organization

```typescript
// src/routes/index.ts
import { Router } from 'express';
import userRoutes from './users';
import authRoutes from './auth';

const router = Router();

// ✅ GOOD: Modular route organization
router.use('/auth', authRoutes);
router.use('/users', userRoutes);

export default router;
```

```typescript
// src/routes/users.ts
import { Router } from 'express';
import { authenticate, authorize, authorizeSelfOr } from '../middleware/auth';
import { validate, validateObjectId } from '../middleware/validation';
import { userSchemas } from '../utils/validation';
import * as userController from '../controllers/userController';

const router = Router();

// Every route below needs a valid token, and every :id must be a valid ObjectId
router.use(authenticate);
router.param('id', validateObjectId);

// ✅ GOOD: Descriptive routes with middleware chain.
// Being logged in is not enough: each route also says who may call it.
router
  .route('/')
  .get(
    authorize('admin'),
    userController.getAllUsers
  )
  .post(
    authorize('admin'),
    validate(userSchemas.createUser),
    userController.createUser
  );

router
  .route('/:id')
  .get(
    authorizeSelfOr('admin'),
    userController.getUserById
  )
  .patch(
    authorizeSelfOr('admin'),
    validate(userSchemas.updateUser),
    userController.updateUser
  )
  .delete(
    authorize('admin'),
    userController.deleteUser
  );

export default router;
```

### 🎯 RESTful Route Conventions

```typescript
// ✅ GOOD: Follow REST conventions
/*
GET    /api/v1/users           - Get all users
GET    /api/v1/users/:id       - Get user by ID
POST   /api/v1/users           - Create new user
PATCH  /api/v1/users/:id       - Update user (partial)
PUT    /api/v1/users/:id       - Replace user (full)
DELETE /api/v1/users/:id       - Delete user

GET    /api/v1/users/:id/posts - Get user's posts (nested resource)
POST   /api/v1/users/:id/posts - Create post for user
*/

// ❌ AVOID: Non-RESTful routes
/*
GET    /api/v1/getUsers
POST   /api/v1/deleteUser
GET    /api/v1/user-posts
*/
```

## 🎭 Middleware Best Practices

### 🔐 Authentication Middleware

`TokenExpiredError` is a subclass of `JsonWebTokenError`, so it has to be tested first. The accepted algorithm is pinned, so the token's own header cannot choose another one.

```typescript
// src/middleware/auth.ts
import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import config from '../config';
import { AppError } from '../utils/errors';

// ✅ GOOD: Extend Express Request type
declare global {
  namespace Express {
    interface Request {
      user?: {
        id: string;
        email: string;
        role: string;
      };
    }
  }
}

export const authenticate = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  const authHeader = req.headers.authorization;

  if (!authHeader?.startsWith('Bearer ')) {
    return next(new AppError('No token provided', 401));
  }

  try {
    const payload = jwt.verify(authHeader.substring(7), config.jwt.secret, {
      algorithms: ['HS256']
    }) as { id: string; email: string; role: string };

    req.user = { id: payload.id, email: payload.email, role: payload.role };
    next();
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      next(new AppError('Token expired', 401));
    } else if (error instanceof jwt.JsonWebTokenError) {
      next(new AppError('Invalid token', 401));
    } else {
      next(error);
    }
  }
};

// ✅ GOOD: Role-based authorization
export const authorize = (...roles: string[]) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(new AppError('Not authenticated', 401));
    }

    if (!roles.includes(req.user.role)) {
      return next(new AppError('Not authorized', 403));
    }

    next();
  };
};

// ✅ GOOD: Ownership check. Without it, any user can read or change any other
// user by putting a different id in the URL.
export const authorizeSelfOr = (...roles: string[]) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.user && req.user.id === req.params.id) {
      return next();
    }
    authorize(...roles)(req, res, next);
  };
};
```

### ✅ Validation Middleware

```typescript
// src/middleware/validation.ts
import { Request, Response, NextFunction } from 'express';
import Joi from 'joi';
import { isValidObjectId } from 'mongoose';
import { AppError } from '../utils/errors';

// ✅ GOOD: Generic validation middleware
export const validate = (schema: Joi.ObjectSchema) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    const { error, value } = schema.validate(req.body, {
      abortEarly: false,
      stripUnknown: true
    });

    if (error) {
      const errors = error.details.map(detail => ({
        field: detail.path.join('.'),
        message: detail.message
      }));

      return next(new AppError('Validation failed', 400, errors));
    }

    // Replace body with validated value
    req.body = value;
    next();
  };
};

// For router.param('id', ...): a malformed id is the client's mistake, not a 500
export const validateObjectId = (
  req: Request, res: Response, next: NextFunction, id: string
): void => {
  next(isValidObjectId(id) ? undefined : new AppError('Invalid id', 400));
};
```

```typescript
// src/utils/validation.ts
import Joi from 'joi';

// bcrypt only looks at the first 72 bytes, so longer passwords are refused
const password = Joi.string().min(8).max(72, 'utf8');

export const authSchemas = {
  // No role here: stripUnknown drops it, so nobody can register as an admin
  register: Joi.object({
    name: Joi.string().min(2).max(50).required(),
    email: Joi.string().email().lowercase().required(),
    password: password.required()
  }),

  login: Joi.object({
    email: Joi.string().email().lowercase().required(),
    password: Joi.string().required()
  })
};

export const userSchemas = {
  createUser: Joi.object({
    name: Joi.string().min(2).max(50).required(),
    email: Joi.string().email().lowercase().required(),
    password: password.required(),
    role: Joi.string().valid('user', 'admin').default('user')
  }),

  updateUser: Joi.object({
    name: Joi.string().min(2).max(50),
    email: Joi.string().email().lowercase(),
    password
  }).min(1)
};
```

### 🚨 Error Handling Middleware

```typescript
// src/utils/errors.ts

// ✅ GOOD: Custom error class. Its message is meant for the client.
export class AppError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 500,
    public readonly details?: unknown
  ) {
    super(message);
    this.name = 'AppError';
  }
}
```

```typescript
// src/middleware/errorHandler.ts
import { Request, Response, NextFunction } from 'express';
import logger from '../config/logger';
import { AppError } from '../utils/errors';

// Errors we did not create ourselves. body-parser marks client mistakes, such as
// malformed JSON, with a 4xx status and expose = true. Everything else becomes a
// generic 500: the original message may contain queries, paths or host names.
const toAppError = (err: unknown): AppError => {
  if (err instanceof AppError) return err;
  if (err instanceof Error && 'expose' in err && err.expose === true
      && 'status' in err && typeof err.status === 'number') {
    return new AppError(err.message, err.status);
  }
  return new AppError('Internal server error', 500);
};

// ✅ GOOD: Central error handler. Express recognises it by its four parameters,
// so `next` has to stay even where it is not used.
export const errorHandler = (
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  const appError = toAppError(err);

  // The log gets the original error, the client does not
  logger.log(appError.statusCode >= 500 ? 'error' : 'warn', 'Request failed', {
    statusCode: appError.statusCode,
    method: req.method,
    url: req.originalUrl,
    error: err instanceof Error ? err.stack : String(err)
  });

  // The response has already started: let Express close the connection
  if (res.headersSent) {
    return next(err);
  }

  res.status(appError.statusCode).json({
    status: 'error',
    message: appError.message,
    ...(appError.details !== undefined && { details: appError.details })
  });
};

// ✅ GOOD: 404 handler
export const notFoundHandler = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  next(new AppError(`Route ${req.originalUrl} not found`, 404));
};

// ✅ GOOD (Express 4): Async error wrapper
// On Express 5, rejected promises from async handlers are forwarded to the
// error middleware automatically, so this wrapper is no longer needed there.
export const catchAsync = (
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>
) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res, next).catch(next);
  };
};
```

### 📊 Request Logging Middleware

```typescript
// src/middleware/requestLogger.ts
import { Request, Response, NextFunction } from 'express';
import logger from '../config/logger';

// ✅ GOOD: Structured request logging, as an alternative to morgan in app.ts
export const requestLogger = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  const startTime = Date.now();

  // Log request
  logger.info({
    type: 'request',
    method: req.method,
    url: req.originalUrl,
    ip: req.ip,
    userAgent: req.get('user-agent')
  });

  // Capture response
  res.on('finish', () => {
    const duration = Date.now() - startTime;

    logger.info({
      type: 'response',
      method: req.method,
      url: req.originalUrl,
      statusCode: res.statusCode,
      duration: `${duration}ms`
    });
  });

  next();
};
```

## 🎮 Controller Best Practices

### ✅ Controller Pattern

```typescript
// src/controllers/userController.ts
import { Request, Response, NextFunction } from 'express';
import * as userService from '../services/userService';
import { catchAsync } from '../middleware/errorHandler';
import { AppError } from '../utils/errors';

// ✅ GOOD: Thin controllers with service layer
export const getAllUsers = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    // Parse query parameters
    // Bounded and restricted to known values: the client does not decide
    // how many rows are loaded or which field is sorted on
    const page = Math.max(Number.parseInt(String(req.query.page), 10) || 1, 1);
    const limit = Math.min(Math.max(Number.parseInt(String(req.query.limit), 10) || 10, 1), 100);
    const sortBy = req.query.sortBy === 'name' ? 'name' : 'createdAt';
    const order = req.query.order === 'asc' ? 'asc' : 'desc';

    // Call service
    const result = await userService.getAllUsers({
      page,
      limit,
      sortBy,
      order
    });

    // Send response
    res.status(200).json({
      status: 'success',
      data: result.data,
      pagination: {
        page: result.page,
        limit: result.limit,
        total: result.total,
        pages: result.pages
      }
    });
  }
);

export const getUserById = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const { id } = req.params;

    const user = await userService.getUserById(id);

    if (!user) {
      return next(new AppError('User not found', 404));
    }

    res.status(200).json({
      status: 'success',
      data: user
    });
  }
);

export const createUser = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const userData = req.body;

    const user = await userService.createUser(userData);

    res.status(201).json({
      status: 'success',
      data: user
    });
  }
);

export const updateUser = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const { id } = req.params;
    const updates = req.body;

    const user = await userService.updateUser(id, updates);

    if (!user) {
      return next(new AppError('User not found', 404));
    }

    res.status(200).json({
      status: 'success',
      data: user
    });
  }
);

export const deleteUser = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const { id } = req.params;

    await userService.deleteUser(id);

    res.status(204).send();
  }
);
```

## 🏢 Service Layer Best Practices

### ✅ Service Pattern

```typescript
// src/services/userService.ts
import { User, UserDocument, UserFields } from '../models/User';
import { AppError } from '../utils/errors';
import { hashPassword } from './authService';

interface PaginationOptions {
  page: number;
  limit: number;
  sortBy: 'name' | 'createdAt';
  order: 'asc' | 'desc';
}

type NewUser = Pick<UserFields, 'name' | 'email' | 'password'> & Partial<Pick<UserFields, 'role'>>;

interface PaginatedResult<T> {
  data: T[];
  page: number;
  limit: number;
  total: number;
  pages: number;
}

// ✅ GOOD: Service contains business logic
export const getAllUsers = async (
  options: PaginationOptions
): Promise<PaginatedResult<UserDocument>> => {
  const { page, limit, sortBy, order } = options;
  const skip = (page - 1) * limit;

  const [users, total] = await Promise.all([
    User.find()
      .sort({ [sortBy]: order })
      .skip(skip)
      .limit(limit),
    User.countDocuments()
  ]);

  return {
    data: users,
    page,
    limit,
    total,
    pages: Math.ceil(total / limit)
  };
};

export const getUserById = async (id: string): Promise<UserDocument | null> => {
  return User.findById(id);
};

export const createUser = async (userData: NewUser): Promise<UserDocument> => {
  try {
    return await User.create({
      ...userData,
      password: await hashPassword(userData.password)
    });
  } catch (error) {
    // Let the unique index decide. Looking the email up first leaves a gap in
    // which two requests can both find it free.
    if (error instanceof Error && 'code' in error && error.code === 11000) {
      throw new AppError('Email already in use', 409);
    }
    throw error;
  }
};

export const updateUser = async (
  id: string,
  updates: Partial<NewUser>
): Promise<UserDocument | null> => {
  const changes = { ...updates };
  // Hash password if it's being updated
  if (changes.password) {
    changes.password = await hashPassword(changes.password);
  }

  try {
    return await User.findByIdAndUpdate(id, changes, { new: true, runValidators: true });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 11000) {
      throw new AppError('Email already in use', 409);
    }
    throw error;
  }
};

export const deleteUser = async (id: string): Promise<void> => {
  const user = await User.findByIdAndDelete(id);

  if (!user) {
    throw new AppError('User not found', 404);
  }
};
```

## 🔒 Security Best Practices

Security headers, CORS, rate limiting and the body size limit are already in `app.ts`. Two things are left: logging users in, and handling the input they send.

### 🔐 Authentication Best Practices

```typescript
// src/services/authService.ts
import jwt from 'jsonwebtoken';
import bcrypt from 'bcrypt';
import { User, UserDocument } from '../models/User';
import { AppError } from '../utils/errors';
import config from '../config';

// ✅ GOOD: Secure password hashing
export const hashPassword = (password: string): Promise<string> => {
  return bcrypt.hash(password, 12);
};

// ✅ GOOD: Short-lived access token. It cannot be revoked before it expires,
// so keep the lifetime short.
export const generateToken = (user: UserDocument): string => {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role },
    config.jwt.secret,
    { algorithm: 'HS256', expiresIn: config.jwt.expiresInSeconds }
  );
};

// Compared against when the email is unknown, so that both cases take equally
// long and the response time does not reveal which emails are registered
const dummyHash = hashPassword('no-such-user');

// ✅ GOOD: Login service
export const login = async (
  email: string,
  password: string
): Promise<{ user: UserDocument; token: string }> => {
  // The model hides the password hash; ask for it explicitly
  const user = await User.findOne({ email }).select('+password');
  const matches = await bcrypt.compare(password, user?.password ?? await dummyHash);

  if (!user || !matches) {
    throw new AppError('Invalid email or password', 401);
  }

  return { user, token: generateToken(user) };
};
```

```typescript
// src/routes/auth.ts
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { catchAsync } from '../middleware/errorHandler';
import { validate } from '../middleware/validation';
import { authSchemas } from '../utils/validation';
import * as authService from '../services/authService';
import * as userService from '../services/userService';

const router = Router();

// Much stricter than the general limit: it slows down password guessing
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { status: 'error', message: 'Too many login attempts, please try again later.' }
});

router.post('/register', validate(authSchemas.register), catchAsync(async (req, res) => {
  const user = await userService.createUser(req.body);
  res.status(201).json({ status: 'success', data: { user, token: authService.generateToken(user) } });
}));

router.post('/login', loginLimiter, validate(authSchemas.login), catchAsync(async (req, res) => {
  const { user, token } = await authService.login(req.body.email, req.body.password);
  res.json({ status: 'success', data: { user, token } });
}));

export default router;
```

### 🔑 Handling User Input

- **Validate on the way in.** The Joi schemas fix the type of every field. That also blocks NoSQL injection through the body: `{"email": {"$gt": ""}}` is not a string and is rejected. `sanitizeFilter` in `database.ts` is the second line of defence.
- **Escape on the way out.** Do not run `escape()` on input before storing it. It turns `O'Brien` into `O&#x27;Brien` in your database and in every client that is not a web page. HTML escaping belongs to the code that renders HTML, and frameworks such as React do it by default.
- **Restrict URLs by scheme.** `Joi.string().uri({ scheme: ['https'] })` keeps `javascript:` links out. If your server fetches a URL that a user supplied, you also need to block internal addresses, or the user can reach your private network through you (SSRF).

## ⚡ Performance Optimization

### 🚀 Caching Strategy

A shared response cache is only safe for responses that are the same for everybody. This middleware therefore steps aside as soon as a request carries credentials; otherwise one user's `/users` response would be served to the next caller. It stores only `200` responses, so an error is never replayed either.

```typescript
// src/middleware/cache.ts
import { Request, Response, NextFunction } from 'express';
import { redis } from '../config/redis';
import logger from '../config/logger';

// ✅ GOOD: Response caching for public GET routes only
export const cachePublic = (seconds: number = 300) => {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (req.method !== 'GET' || req.headers.authorization || req.headers.cookie) {
      return next();
    }

    const key = `cache:${req.originalUrl}`;
    const cached = await redis.get(key).catch(() => null); // Redis down: act as a miss

    if (cached) {
      res.set('X-Cache', 'HIT').type('json').send(cached);
      return;
    }

    res.set('X-Cache', 'MISS');
    const sendJson = res.json.bind(res);
    res.json = (body: unknown): Response => {
      if (res.statusCode === 200) {
        redis.set(key, JSON.stringify(body), 'EX', seconds)
          .catch((error) => logger.warn('Could not write to cache', error));
      }
      return sendJson(body);
    };

    next();
  };
};

// Example: router.get('/products', cachePublic(60), productController.list);

// ✅ GOOD: Cache invalidation with SCAN. KEYS blocks Redis for all clients
// while it walks the whole keyspace.
export const invalidateCache = async (pathPrefix: string): Promise<void> => {
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', `cache:${pathPrefix}*`, 'COUNT', 100);
    if (keys.length > 0) {
      await redis.unlink(...keys);
    }
    cursor = next;
  } while (cursor !== '0');
};
```

### 📊 Database Query Optimization

Add an index for each query you actually run, not for every field: every index has to be updated on every write. Here that means one for the login lookup and one for the default sort order of the user list.

```typescript
// src/models/User.ts
import { HydratedDocument, Schema, model } from 'mongoose';

export interface UserFields {
  name: string;
  email: string;
  password: string; // bcrypt hash
  role: 'user' | 'admin';
  createdAt: Date;
}

export type UserDocument = HydratedDocument<UserFields>;

const userSchema = new Schema<UserFields>(
  {
    name: { type: String, required: true },
    // unique already creates an index; adding index: true would be redundant
    email: { type: String, required: true, unique: true, lowercase: true },
    // Left out of query results unless a query asks for '+password'
    password: { type: String, required: true, select: false },
    role: { type: String, enum: ['user', 'admin'], default: 'user' },
    createdAt: { type: Date, default: Date.now }
  },
  {
    toJSON: {
      // select: false does not apply to a document that was just created,
      // so the hash is removed again before it can reach a response
      transform: (_doc, ret: Partial<UserFields>) => {
        delete ret.password;
        return ret;
      }
    }
  }
);

userSchema.index({ createdAt: -1 });

export const User = model<UserFields>('User', userSchema);
```

### 🎯 Response Compression

```typescript
// src/app.ts
import compression from 'compression';

// ✅ GOOD: Compress responses
app.use(compression({
  filter: (req, res) => {
    if (req.headers['x-no-compression']) {
      return false;
    }
    return compression.filter(req, res);
  },
  level: 6
}));
```

## 🧪 Testing Best Practices

### ✅ Unit Testing Controllers

```typescript
// src/tests/setup.ts (listed under "setupFiles" in the Jest config)
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.JWT_SECRET = 'test-secret-that-is-at-least-32-characters';
process.env.MONGODB_URI ??= 'mongodb://localhost:27017/myapp-test';
```

```typescript
// src/tests/unit/userController.test.ts
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../../app';
import * as userService from '../../services/userService';

jest.mock('../../services/userService');
const mockedService = jest.mocked(userService);

const adminId = '64b000000000000000000001';
const userId = '64b000000000000000000002';

// A real token, so that the test also covers authenticate and authorize
const tokenFor = (id: string, role: string): string =>
  'Bearer ' + jwt.sign({ id, email: 'test@example.com', role }, process.env.JWT_SECRET!);

describe('User Controller', () => {
  const app = createApp();

  describe('GET /api/v1/users', () => {
    it('returns users with pagination to an admin', async () => {
      const mockUsers = [
        { id: '1', name: 'John Doe', email: 'john@example.com' },
        { id: '2', name: 'Jane Doe', email: 'jane@example.com' }
      ];
      mockedService.getAllUsers.mockResolvedValue({
        data: mockUsers as never, page: 1, limit: 10, total: 2, pages: 1
      });

      const response = await request(app)
        .get('/api/v1/users')
        .set('Authorization', tokenFor(adminId, 'admin'))
        .expect(200);

      expect(response.body.data).toEqual(mockUsers);
      expect(response.body.pagination.total).toBe(2);
    });

    it('rejects a missing token and a normal user', async () => {
      await request(app).get('/api/v1/users').expect(401);
      await request(app)
        .get('/api/v1/users')
        .set('Authorization', tokenFor(userId, 'user'))
        .expect(403);
    });

    it('reports an expired token as expired', async () => {
      const expired = jwt.sign({ id: userId, role: 'user' }, process.env.JWT_SECRET!, { expiresIn: -10 });

      const response = await request(app)
        .get('/api/v1/users')
        .set('Authorization', `Bearer ${expired}`)
        .expect(401);

      expect(response.body.message).toBe('Token expired');
    });
  });

  describe('GET /api/v1/users/:id', () => {
    it('returns 404 if the user does not exist', async () => {
      mockedService.getUserById.mockResolvedValue(null);

      const response = await request(app)
        .get(`/api/v1/users/${userId}`)
        .set('Authorization', tokenFor(userId, 'user'))
        .expect(404);

      expect(response.body.status).toBe('error');
    });

    it("does not let a user read someone else's record", async () => {
      await request(app)
        .get(`/api/v1/users/${adminId}`)
        .set('Authorization', tokenFor(userId, 'user'))
        .expect(403);
    });
  });
});
```

### ✅ Integration Testing

This test needs a real MongoDB, for example `docker run --rm -p 27017:27017 mongo:8` or the `mongodb-memory-server` package. It deletes all users, so never point it at a shared database.

```typescript
// src/tests/integration/auth.test.ts
import request from 'supertest';
import { createApp } from '../../app';
import { connectDatabase, disconnectDatabase } from '../../config/database';
import { User } from '../../models/User';

describe('Auth Integration Tests', () => {
  const app = createApp();

  beforeAll(async () => {
    await connectDatabase();
    await User.init(); // wait until the unique index exists
  });

  afterAll(async () => {
    await disconnectDatabase();
  });

  beforeEach(async () => {
    await User.deleteMany({});
  });

  describe('POST /api/v1/auth/register', () => {
    it('should register a new user', async () => {
      const userData = {
        name: 'John Doe',
        email: 'john@example.com',
        password: 'password123'
      };

      const response = await request(app)
        .post('/api/v1/auth/register')
        .send(userData)
        .expect(201);

      expect(response.body.status).toBe('success');
      expect(response.body.data.user.email).toBe(userData.email);
      expect(response.body.data.token).toBeDefined();
      expect(response.body.data.user.password).toBeUndefined();
    });

    it('should ignore a role sent by the client', async () => {
      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({ name: 'Eve', email: 'eve@example.com', password: 'password123', role: 'admin' })
        .expect(201);

      expect(response.body.data.user.role).toBe('user');
    });

    it('should not register user with duplicate email', async () => {
      const userData = {
        name: 'John Doe',
        email: 'john@example.com',
        password: 'password123'
      };

      await request(app).post('/api/v1/auth/register').send(userData);

      const response = await request(app)
        .post('/api/v1/auth/register')
        .send(userData)
        .expect(409);

      expect(response.body.status).toBe('error');
    });
  });
});
```

## 📝 Logging Best Practices

### 🔍 Winston Logger Setup

```typescript
// src/config/logger.ts
import winston from 'winston';

const level = process.env.LOG_LEVEL || 'info';

// ✅ GOOD: Structured logging with Winston, one JSON object per line on stdout.
// In a container the platform collects stdout; log files would fill the
// container's disk and disappear with it.
const logger = winston.createLogger({
  level: level === 'silent' ? 'error' : level,
  silent: level === 'silent',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  defaultMeta: { service: 'express-api' },
  transports: [new winston.transports.Console()]
});

export default logger;
```

## 🚀 Deployment Best Practices

### 📦 Production Dependencies

> **Version note:** This manifest stays on Express 4. Express 5 is now the default `latest` release on npm and forwards async errors by itself; after upgrading, `catchAsync` can go. The ESLint setup is the one from the [TypeScript post](/posts/typescript-best-practices-comprehensive-guide/#-eslint-configuration-for-typescript).

```json
{
  "name": "express-api",
  "version": "1.0.0",
  "scripts": {
    "dev": "tsx watch src/server.ts",
    "build": "tsc",
    "start": "node dist/server.js",
    "test": "jest",
    "test:watch": "jest --watch",
    "test:coverage": "jest --coverage",
    "lint": "eslint src",
    "format": "prettier --write \"src/**/*.ts\""
  },
  "jest": {
    "preset": "ts-jest",
    "testEnvironment": "node",
    "roots": ["<rootDir>/src"],
    "setupFiles": ["<rootDir>/src/tests/setup.ts"]
  },
  "dependencies": {
    "bcrypt": "^6.0.0",
    "compression": "^1.8.0",
    "cors": "^2.8.5",
    "dotenv": "^17.0.0",
    "express": "^4.21.2",
    "express-rate-limit": "^8.0.0",
    "helmet": "^8.0.0",
    "ioredis": "^5.6.0",
    "joi": "^18.0.0",
    "jsonwebtoken": "^9.0.2",
    "mongoose": "^8.16.0",
    "morgan": "^1.10.0",
    "winston": "^3.17.0"
  },
  "devDependencies": {
    "@eslint/js": "^9.0.0",
    "@types/bcrypt": "^6.0.0",
    "@types/compression": "^1.8.0",
    "@types/cors": "^2.8.17",
    "@types/express": "^4.17.21",
    "@types/jest": "^30.0.0",
    "@types/jsonwebtoken": "^9.0.7",
    "@types/morgan": "^1.9.9",
    "@types/node": "^22.0.0",
    "@types/supertest": "^6.0.2",
    "eslint": "^9.0.0",
    "jest": "^30.0.0",
    "prettier": "^3.0.0",
    "supertest": "^7.0.0",
    "ts-jest": "^29.4.0",
    "tsx": "^4.0.0",
    "typescript": "^5.9.0",
    "typescript-eslint": "^8.0.0"
  }
}
```

The project compiles to CommonJS, so `tsconfig.json` uses the Node.js settings `"module": "nodenext"` and `"moduleResolution": "nodenext"`, plus `"strict": true`, `"esModuleInterop": true`, `"isolatedModules": true`, `"rootDir": "src"` and `"outDir": "dist"`.

### 🐳 Docker Configuration

```dockerfile
# Dockerfile
# Node.js 20 reached end-of-life in April 2026; use a current LTS line
FROM node:22-alpine AS builder

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install dependencies
RUN npm ci

# Copy source code
COPY . .

# Build TypeScript
RUN npm run build

# Production image
FROM node:22-alpine

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install production dependencies only
RUN npm ci --omit=dev

# Copy built files from builder
COPY --from=builder /app/dist ./dist

# Create non-root user
RUN addgroup -g 1001 -S nodejs && \
    adduser -S nodejs -u 1001

USER nodejs

EXPOSE 3000

CMD ["node", "dist/server.js"]
```

Add a `.dockerignore` with at least `node_modules`, `dist`, `.git` and `.env`. Otherwise `COPY . .` copies your local secrets into the build image.

```yaml
# docker-compose.yml (local use: MongoDB and Redis run without a password here)
services:
  api:
    build: .
    ports:
      - '3000:3000'
    environment:
      - NODE_ENV=production
      - PORT=3000
      - MONGODB_URI=mongodb://mongo:27017/myapp   # service names, not localhost
      - REDIS_HOST=redis
      - JWT_SECRET=${JWT_SECRET:?set it in .env}
    depends_on:
      - mongo
      - redis
    restart: unless-stopped

  mongo:
    image: mongo:8
    volumes:
      - mongo_data:/data/db
    restart: unless-stopped

  redis:
    image: redis:7-alpine
    restart: unless-stopped

volumes:
  mongo_data:
```

## 📊 Monitoring and Observability

### 📈 Health Checks

Two questions need two endpoints. `/health` answers "is the process alive?"; if it fails, restart the container. `/ready` answers "can it serve traffic?"; if it fails, stop sending requests but do not restart. If one endpoint did both, a short database outage would make the orchestrator restart every instance at once.

```typescript
// src/routes/health.ts
import { Router } from 'express';
import { isDatabaseReady } from '../config/database';
import { isRedisReady } from '../config/redis';

const router = Router();

// Liveness: checks no dependencies
router.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

// Readiness: 503 takes this instance out of the load balancer
router.get('/ready', (req, res) => {
  const checks = { database: isDatabaseReady(), redis: isRedisReady() };
  const ready = checks.database && checks.redis;
  res.status(ready ? 200 : 503).json({ status: ready ? 'ok' : 'unavailable', checks });
});

export default router;
```

## 📚 Summary and Quick Reference

### 🎯 Key Principles

1. **Modular Architecture**: Separate concerns (routes, controllers, services, models)
2. **Error Handling**: Centralized error handling with proper logging
3. **Security First**: Use helmet, rate limiting and input validation, and check on every route who may call it
4. **Type Safety**: Use TypeScript for better maintainability
5. **Testing**: Write comprehensive unit and integration tests
6. **Performance**: Implement caching, compression, and database optimization
7. **Monitoring**: Health checks, logging, and metrics

### 🛠️ Essential Middleware Stack

The order matters. Cheap checks that can reject a request come first, and error handling comes last.

```typescript
// Recommended middleware order (options left out; see app.ts)
app.use(healthRoutes);          // Probes, never rate limited
app.use(helmet());              // Security headers
app.use(cors(config.cors));     // CORS with an explicit origin list
app.use(compression());         // Response compression
app.use(requestLogger);         // Request logging
app.use(rateLimit());           // Rate limiting
app.use(express.json());        // Body parsing
app.use('/api/v1', routes);     // Routes: authenticate, authorize, validate
app.use(notFoundHandler);       // 404
app.use(errorHandler);          // Error handling (last!)
```

### 📖 Recommended Project Commands

```bash
# Development
npm run dev              # Start dev server with hot reload

# Building
npm run build            # Compile TypeScript to JavaScript

# Production
npm start               # Start production server

# Testing
npm test                # Run tests
npm run test:watch      # Run tests in watch mode
npm run test:coverage   # Generate coverage report

# Code Quality
npm run lint            # Run ESLint
npm run format          # Format code with Prettier

# Docker
docker compose up       # Start all services
docker compose down     # Stop all services
```

### 🎨 API Response Format

```jsonc
// ✅ GOOD: Consistent response format
// Success response
{
  "status": "success",
  "data": { /* response data */ },
  "pagination": { /* if applicable */ }
}

// Error response
{
  "status": "error",
  "message": "Error message",
  "details": [ /* validation errors if applicable */ ]
}
```

## 🎓 Further Learning Resources

- **Official Documentation**: [Express.js Guide](https://expressjs.com/en/guide/routing.html)
- **Security**: [Express Security Best Practices](https://expressjs.com/en/advanced/best-practice-security.html)
- **Performance**: [Express Performance Best Practices](https://expressjs.com/en/advanced/best-practice-performance.html)
- **TypeScript with Express**: [TypeScript Deep Dive](https://basarat.gitbook.io/typescript/)
- **Testing**: [Supertest Documentation](https://github.com/visionmedia/supertest)

## 🎯 Conclusion

Express.js provides a solid foundation for building Node.js backend applications, but success depends on implementing proper architecture, security, and best practices. By following the patterns and practices outlined in this guide, you'll build maintainable, scalable, and production-ready Express applications.

**Key Takeaways:**
- Structure your application with clear separation of concerns
- Implement comprehensive error handling and logging
- Prioritize security at every layer
- Test through the real middleware chain, including authentication
- Use TypeScript for better maintainability and developer experience
- Monitor your application's health and performance

---

**Related Posts:**
- [TypeScript Best Practices: A Comprehensive Guide to Type-Safe Development](/posts/typescript-best-practices-comprehensive-guide/)
- [Building Production Kubernetes Platform with AWS EKS and CDK](/posts/building-production-kubernetes-platform-aws-eks-cdk/)
- [Microservices Architecture Patterns](/posts/microservices-architecture-patterns/)

