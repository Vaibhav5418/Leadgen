require('./config/env');
const express = require('express');
const cors = require('cors');
const compression = require('compression');
const { connectDB, isDBConnected, getConnectionPromise } = require('./db/connection');

const app = express();
app.disable('x-powered-by');

// Enable compression for all responses
app.use(compression());

// Middleware
const requestIdMiddleware = require('./middleware/requestId');
app.use(requestIdMiddleware);
const vercelOrigins = [
  process.env.VERCEL_URL,
  process.env.VERCEL_BRANCH_URL,
  process.env.VERCEL_PROJECT_PRODUCTION_URL,
]
  .filter(Boolean)
  .map(host => (host.startsWith('http') ? host : `https://${host}`));

const allowedOrigins = [
  process.env.FRONTEND_URL,
  ...vercelOrigins,
  ...(process.env.FRONTEND_PREVIEW_URLS || '')
    .split(',')
    .map(url => url.trim())
    .filter(Boolean)
].filter(Boolean);

app.use(cors((req, callback) => {
  const origin = req.headers.origin;
  if (!origin) {
    // Allow localhost dev or backend health checks
    return callback(null, { origin: true, credentials: true });
  }

  // Allow same-origin browser requests (covers Vercel production aliases, preview URLs, and custom domains)
  const forwardedHost = req.headers['x-forwarded-host'];
  const host = (typeof forwardedHost === 'string' ? forwardedHost.split(',')[0].trim() : null) || req.headers.host;
  const forwardedProto = req.headers['x-forwarded-proto'];
  const proto = (typeof forwardedProto === 'string' ? forwardedProto.split(',')[0].trim() : null) || req.protocol || 'https';
  if (host && (origin === `${proto}://${host}` || origin === `https://${host}` || origin === `http://${host}`)) {
    return callback(null, { origin: true, credentials: true });
  }

  // In development mode, allow local frontend servers
  if (process.env.NODE_ENV !== 'production') {
    const isLocalhost = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
    if (isLocalhost) {
      return callback(null, { origin: true, credentials: true });
    }
  }

  if (allowedOrigins.includes(origin)) {
    return callback(null, { origin: true, credentials: true });
  }

  const corsError = new Error('Origin not allowed by CORS');
  corsError.statusCode = 403;
  return callback(corsError);
}));
// JSON body limit: 2MB is adequate for all API payloads; file uploads use separate multer middleware (10MB)
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

const mongoSanitize = require('express-mongo-sanitize');
// Express 5 defines req.query as a read-only getter, so sanitize each request part without reassigning req.query directly
app.use((req, res, next) => {
  if (req.body) req.body = mongoSanitize.sanitize(req.body);
  if (req.params) req.params = mongoSanitize.sanitize(req.params);
  if (req.headers) mongoSanitize.sanitize(req.headers);
  if (req.query) {
    const sanitizedQuery = mongoSanitize.sanitize({ ...req.query });
    Object.defineProperty(req, 'query', {
      value: sanitizedQuery,
      writable: true,
      enumerable: true,
      configurable: true
    });
  }
  next();
});

// Lightweight health check endpoint (for Render uptime pings)
// Returns immediately without checking database
app.get('/health', (req, res) => {
  res.status(200).send('OK');
});

// MongoDB connection - start in background (non-blocking)
// Server will start even if DB connection is still establishing
connectDB();

// Ensure serverless cold starts await the in-flight DB connection before handling API requests
app.use('/api', async (req, res, next) => {
  if (req.path === '/health') {
    return next();
  }
  if (!isDBConnected()) {
    await getConnectionPromise();
  }
  next();
});

// Routes
app.use('/api/auth', require('./routes/auth'));
app.use('/api/linkedin', require('./routes/linkedin'));
app.use('/api/master-dashboard', require('./routes/master-dashboard'));
app.use('/api/company-analysis', require('./routes/company-analysis'));
app.use('/api/categories', require('./routes/categories'));
app.use('/api/projects', require('./routes/projects'));
app.use('/api/activities', require('./routes/activities'));
app.use('/api/ai', require('./routes/ai'));
app.use('/api/integrations', require('./routes/integrations'));
app.use('/api/admin', require('./routes/admin'));

// Detailed health check endpoint (includes database status)
app.get('/api/health', (req, res) => {
  const { isDBConnected } = require('./db/connection');
  res.json({ 
    status: 'OK',
    database: isDBConnected() ? 'Connected' : 'Disconnected'
  });
});

// Global Error Handler
const errorHandler = require('./middleware/errorHandler');
app.use(errorHandler);

module.exports = app;
