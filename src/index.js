'use strict';
/**
 * index.js (raíz) — API Gateway AntojadosMX
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * DOMINIO:      AntojadosMX — API Gateway
 * RESPONSABLE:  Configuración principal del servidor Express.
 *               Monta middlewares globales (CORS, JSON, proxies),
 *               routers del dominio Antojados, y documentación Swagger/OpenAPI.
 *
 * PROXIES CONFIGURADOS:
 *   /api/media/*            → Media Engine V3 (puerto 4100)
 *
 * SUB-ROUTERS MONTADOS (solo dominio Antojados):
 *   /api/v1/antojados       → antojadosRouter
 *
 * ARQUITECTURA:
 *   Vertical:   UI → Antojados API → SQL (antojados_core.*)
 *   Transversal: Antojados API → [proxy] → Media Engine (:4100) → SQL (me.*)
 *
 * NO HACE:
 *   - No contiene lógica de negocio de GT (todo se delega vía proxy)
 *   - No escribe en tablas dorado.* (lo hace GT API)
 *   - No procesa multimedia (lo hace Media Engine)
 *
 * REFERENCIAS:
 * Referencia vigente: Antojados/docs/APPS_ANTOJADOS_V2/03b_FEED_SYSTEM.md.
 * ══════════════════════════════════════════════════════════════════════════════
 */
require('dotenv').config();
require('dotenv').config({ path: '/opt/.env' });
const express = require('express');
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const swaggerUi = require('swagger-ui-express');
const { createProxyMiddleware } = require('http-proxy-middleware');
const { connectAll } = require('./db');

const healthRouter       = require('./routes/health');
const antojadosRouter    = require('./routes/v1/antojados');
const suscripcionesResolver = require('./services/antojados/suscripcionesResolver');
const tribePush = require('./services/antojados/tribePush.service');
const app = express();

function startSubscriptionLifecycleMonitor() {
  if (String(process.env.SUBSCRIPTION_LIFECYCLE_MONITOR_ENABLED || '').toLowerCase() !== 'true') {
    console.log('[suscripciones] lifecycle monitor deshabilitado; habilitar explícitamente en el entorno operativo');
    return;
  }
  const configured = Number(process.env.SUBSCRIPTION_LIFECYCLE_INTERVAL_MS || 900000);
  const intervalMs = Number.isFinite(configured) ? Math.max(60000, configured) : 900000;
  const timer = setInterval(() => {
    suscripcionesResolver.refreshAllLifecycles()
      .then(summary => {
        if (summary.expiring || summary.expired) {
          console.log('[suscripciones] lifecycle actualizado', summary);
        }
      })
      .catch(error => console.error('[suscripciones] lifecycle monitor error', error.message));
  }, intervalMs);
  timer.unref();
}

// ─── GT Base URL ──────────────────────────────────────────────────────
// const GT_API_URL = process.env.GT_API_URL || 'http://localhost:4010';

// ─── CORS ─────────────────────────────────────────────────────────────
app.use((req, res, next) => {
  const origin = req.headers.origin || '*';
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type,Authorization,X-App-Version,X-App-Env,X-Device-Platform',
  );
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// ── Media Engine Proxy (NUNCA consumido por UI directo) ──────────────
const MEDIA_ENGINE_URL = process.env.MEDIA_ENGINE_URL || 'http://localhost:4100';
app.options('/api/media/*', (req, res) => {
  const origin = req.headers.origin || '*';
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-App-Version,X-App-Env,X-Device-Platform');
  res.sendStatus(204);
});
app.use(
  '/api/media',
  createProxyMiddleware({
    target: MEDIA_ENGINE_URL,
    changeOrigin: true,
    pathRewrite: { '^/api/media': '/api/media' },
    // http-proxy-middleware 2.0.7 (la instalada): los hooks son opciones de
    // primer nivel. La forma `on: { proxyReq }` pertenece a la 3.x y aqui se
    // ignoraba en silencio: por eso `[media-proxy]` no aparecia en el log.
    onProxyReq: (proxyReq, req) => {
      // El Media Engine solo acepta server-to-server: su guard responde 403 a
      // todo `Origin` ajeno. `changeOrigin` reescribe el Host pero NO el Origin,
      // asi que el WebView de Capacitor (https://localhost en Android,
      // capacitor://localhost en iOS) llegaba con su origen hasta el motor y era
      // rechazado con `origin_not_allowed`. Para el motor esta peticion viene
      // del API, no del dispositivo: se retiran las cabeceras de navegador.
      proxyReq.removeHeader('origin');
      proxyReq.removeHeader('referer');
      proxyReq.removeHeader('x-private-media-token');
      req._mediaProxyStartedAt = Date.now();
      console.log(`[media-proxy] ${req.method} ${req.originalUrl} -> ${MEDIA_ENGINE_URL} bytes=${proxyReq.getHeader('content-length') || 'chunked'} content-length=${req.headers['content-length'] || 'ausente'}`);
    },
    onProxyRes: (proxyRes, req) => {
      const origin = req.headers.origin || '*';
      proxyRes.headers['Access-Control-Allow-Origin'] = origin;
      proxyRes.headers['Vary'] = 'Origin';
      const elapsedMs = req._mediaProxyStartedAt ? Date.now() - req._mediaProxyStartedAt : null;
      console.log(`[media-proxy] ${req.method} ${req.originalUrl} <- ${proxyRes.statusCode} elapsedMs=${elapsedMs ?? 'n/a'}`);
    },
    onError: (err, req, res) => {
      const elapsedMs = req && req._mediaProxyStartedAt ? Date.now() - req._mediaProxyStartedAt : null;
      console.error(`[media-proxy] Error ${req ? `${req.method} ${req.originalUrl}` : 'sin_req'} code=${(err && err.code) || 'sin_codigo'} elapsedMs=${elapsedMs ?? 'n/a'} :: ${err && err.message}`);
      if (res && typeof res.status === 'function') {
        res.status(502).json({
          error: 'media_engine_unreachable',
          message: 'El servicio de medios no esta disponible. Intenta de nuevo.',
          ref: `media-proxy-${Date.now().toString(36)}`,
        });
      }
    },
  }),
);

// ── GT API Proxy (transversal: Antojados API → GT API) ──────────────
// V4 resuelta: GT ya no se monta localmente, se delega a GT API.
// Los módulos GT (config, solutions, services, planning, finance, analytics)
// corren en su propio proceso Express independiente (:4010).
// V5 resuelta: El frontend sigue consumiendo /api/v1/antojados/gt/*
// pero ahora este Gateway proxea a GT API en vez de resolver localmente.
// function createGtProxy() {
//   return createProxyMiddleware({
//     target: GT_API_URL,
//     changeOrigin: true,
//     on: {
//       proxyReq: (_proxyReq, req) => {
//         console.log(`[gt-proxy] ${req.method} ${req.path} → ${GT_API_URL}`);
//       },
//       proxyRes: (proxyRes, req) => {
//         const origin = req.headers.origin || '*';
//         proxyRes.headers['Access-Control-Allow-Origin'] = origin;
//         proxyRes.headers['Vary'] = 'Origin';
//         console.log(`[gt-proxy] ${req.method} ${req.path} ← ${proxyRes.statusCode}`);
//       },
//       error: (err, req, res) => {
//         console.error(`[gt-proxy] Error: ${err.message}`);
//         res.status(502).json({
//           error: 'gt_api_unreachable',
//           message: 'El servicio GT no está disponible.',
//         });
//       },
//     },
//   });
// }

// Módulos GT → proxy a GT API (:4010)
// app.use('/api/v1/config',      createGtProxy());
// app.use('/api/v1/solutions',   createGtProxy());
// app.use('/api/v1/services',    createGtProxy());
// app.use('/api/v1/planning',    createGtProxy());
// app.use('/api/v1/finance',     createGtProxy());
// app.use('/api/v1/analytics',   createGtProxy());
// app.use('/api/v1/antojados/zonad', createGtProxy());

// ── JSON parser ──────────────────────────────────────────────────────
app.use(express.json({ limit: '220mb' }));

app.use((err, req, res, next) => {
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({
      error: 'El video es demasiado grande para subirlo en base64. Recortalo o selecciona uno mas ligero.',
    });
  }
  return next(err);
});

// Servir media subida
const uploadsDir = path.join(__dirname, '..', 'uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });
app.use('/uploads', express.static(uploadsDir));

// Servir descargas de instalador Android (APK) y landing de update por URL/QR
const downloadsDir = path.join(__dirname, '..', 'downloads');
if (!fs.existsSync(downloadsDir)) fs.mkdirSync(downloadsDir, { recursive: true });
app.use('/downloads', express.static(downloadsDir));

// Servir paginas publicas requeridas por Google Play (sin autenticacion).
const publicDir = path.join(__dirname, '..', 'public');
app.use(express.static(publicDir, {
  extensions: ['html'],
  maxAge: '5m',
}));

// Health
app.use('/health', healthRouter);

// Router único del dominio Antojados (vertical)
app.use('/api/v1/antojados', antojadosRouter);

// Swagger / OpenAPI
try {
  const openApiRaw = fs.readFileSync(path.join(__dirname, '..', 'docs', 'openapi.yaml'), 'utf8');
  const openApiSpec = yaml.load(openApiRaw);
  app.get('/openapi.json', (_req, res) => res.json(openApiSpec));
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec, { explorer: true }));
  console.log('[docs] Swagger disponible en /docs');
} catch (err) {
  console.warn('[docs] No se pudo cargar openapi.yaml:', err.message);
}

// 404 genérico
app.use((req, res) => res.status(404).json({ error: 'endpoint_not_found' }));

const HOST = process.env.HOST || '0.0.0.0';
const PORT = process.env.PORT || 8010;

connectAll()
  .then(() => {
    startSubscriptionLifecycleMonitor();
    tribePush.start();
    app.listen(PORT, HOST, () => console.log(`[api-gateway-antojadosmx] corriendo en ${HOST}:${PORT}`));
  })
  .catch((err) => {
    console.error('[db] Error conectando pools:', err.message);
    app.listen(PORT, HOST, () => console.log(`[api-gateway-antojadosmx] corriendo sin DB en ${HOST}:${PORT}`));
  });
