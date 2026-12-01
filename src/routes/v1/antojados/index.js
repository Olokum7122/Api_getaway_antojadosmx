'use strict';
/**
 * routes/v1/antojados/index.js — Agregador de Rutas del Dominio Antojados
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * DOMINIO:      AntojadosMX — Enrutamiento del API Gateway
 * RESPONSABLE:  Montar todos los sub-routers del dominio Antojados
 *               en el router principal /api/v1/antojados.
 *
 * NAMESPACES PROPIETARIOS (CONTRATO_API_OPERACIONES_V1.md §14):
 *   /api/v1/antojados/dimensiones/*           → catálogo, scanner, templates, checked
 *   /api/v1/antojados/cuentas/*               → tenants
 *   /api/v1/antojados/equipo/*                → perfiles, usuarios, UAC, admin changes
 *   /api/v1/antojados/efirma/*                → ciclo de e-firma
 *
 * SUB-ROUTERS (según modelo modelo anterior y modelo vertical/transversal):
 * Referencia vigente: Antojados/docs/APPS_ANTOJADOS_V2/03b_FEED_SYSTEM.md.
 *   auth.routes        → autenticación
 *   app-diag.routes    → diagnóstico de app
 *   feedback.routes    → feedback de usuario
 *   geo.routes         → geografía/contexto (§11.2)
 *   places.routes      → lugares
 *   posts.routes       → soc_posts (§3, §5)
 *   rating.routes      → calificaciones
 *   feedRouter         → feed unificado (§11.4)
 *   social.routes      → social (follows, saves)
 *   sync.routes        → sincronización offline
 *   rewards.routes     → recompensas/cupones
 *   analytics.routes   → analíticas
 *   biz.routes         → biz_posts, registration, expediente (§1, §2, §5)
 *   equipo.routes      → equipo, perfiles, usuarios, UAC, admin changes
 *   instancias.routes  → instancias de negocio
 *   dimensiones.routes → catálogo dimensiones, scanner, templates, checked
 *   cuentas.routes     → tenants
 *   efirma.routes      → e-firma
 *
 * RUTAS GT LEGACY — 🗑️ ELIMINADAS (31/07/2026):
 *   gt-tenants.routes           → /cuentas/tenants/*
 *   gt-efirma.routes            → /efirma/*
 *   gt-dimensions.routes        → /dimensiones/catalog/* + /dimensiones/scanner/*
 *   gt-templates.routes         → /dimensiones/templates/*
 *   gt-checked.routes           → /dimensiones/checked/*
 *   gt-user-account-control.routes → /equipo/user-account-control/*
 *   gt-moderation.routes        → /moderacion/* (nuevo router propietario)
 *   gt-notifications.routes     → /notificaciones/* (nuevo router propietario)
 *   gt-proxy.routes             → 🗑️ ELIMINADO (GT API corre como proceso independiente)
 * No se conserva compatibilidad ni fallback (CONTRATO_SEGUIMIENTO V-03).
 *
 * @see CONTRATO_API_OPERACIONES_V1.md §14 — Namespaces Propietarios
 * @see modelo anterior
 * ══════════════════════════════════════════════════════════════════════════════
 */
const { Router } = require('express');

const router = Router();

// ─── App-facing (dominio Antojados) ─────────────────────────────────
router.use(require('./auth.routes'));
router.use(require('./app-diag.routes'));
router.use(require('./feedback.routes'));
router.use(require('./geo.routes'));
router.use(require('./places.routes'));
router.use(require('./neta.routes'));
router.use(require('./posts.routes'));
router.use(require('./rating.routes'));
router.use(require('./feedRouter'));
router.use(require('./social.routes'));
if (process.env.SPONSOR_MORRAL_ENABLED === 'true') {
  router.use(require('./sponsorSaves.routes'));
}
if (process.env.AMX_TRIBES_ENABLED === 'true') {
  router.use(require('./tribes.routes'));
}
router.use(require('./attention.routes'));
router.use(require('./payments.routes'));
router.use(require('./finanzas.routes'));
router.use(require('./administracion-nomina.routes'));
if (process.env.AMX_PUBLIC_NOTICES_ENABLED === 'true') {
  router.use(require('./amx-public-notices.routes'));
}
if (process.env.GT_CONFIGURATION_SETUP_ENABLED === 'true') {
  const { createProfileRouter } = require('./gt-configuration-profiles.routes');
  const { createLocationRouter } = require('./gt-configuration-locations.routes');
  const { createAccessRouter } = require('./gt-configuration-access.routes');
  const { createUserRouter } = require('./gt-configuration-users.routes');
  router.use('/gt-configuration/profiles', createProfileRouter());
  router.use('/gt-configuration', createLocationRouter());
  router.use('/gt-configuration/instances', createAccessRouter());
  router.use('/gt-configuration/users', createUserRouter());
}
if (process.env.GT_EMPLOYEE_AUTH_ENABLED === 'true') {
  const { createGtAuthInternalRouter } = require('./gt-auth-internal.routes');
  const { createGtAuthService } = require('../../../services/antojados/gt-auth.service');
  const { createGtAuthRepository } = require('../../../services/antojados/gt-auth.repository');
  router.use('/gt-employee-auth', createGtAuthInternalRouter({ service: createGtAuthService(createGtAuthRepository()) }));
}
router.use(require('./sync.routes'));
router.use(require('./rewards.routes'));
router.use(require('./analytics.routes'));
router.use(require('./biz.routes'));
router.use(require('./hipercatalogo.routes'));
if (process.env.AMX_POST_HIPERCAMPOS_ENABLED === 'true') {
  router.use(require('./beneficios.routes'));
}
router.use(require('./tiles.routes'));
router.use(require('./sponsorBrand.routes'));
router.use(require('./equipo.routes'));
router.use(require('./social-deletion-queue.routes'));
router.use(require('./moderacion-reportes.routes'));
router.use(require('./instancias.routes'));

// ─── Namespaces Propietarios (CONTRATO_API_OPERACIONES_V1.md §14) ────
router.use(require('./dimensiones.routes'));
router.use(require('./cuentas.routes'));
router.use(require('./efirma.routes'));
router.use(require('./suscripciones.routes'));
router.use(require('./moderacion.routes'));
router.use(require('./notificaciones.routes'));

// ─── GT Legacy — 🗑️ ELIMINADO (31/07/2026) ─────────────────────────────
// Los 8 routers legacy (/gt/tenants, /gt/efirma, /gt/dimensions,
// /gt/templates, /gt/checked, /gt/moderation, /gt/notifications,
// /gt/user-account-control) fueron migrados a rutas propietarias:
//   /cuentas/*, /efirma/*, /dimensiones/*, /equipo/*, /moderacion/*,
//   /notificaciones/*, /social/report
// No se conserva compatibilidad ni fallback. Ver CONTRATO_SEGUIMIENTO V-03.

module.exports = router;
