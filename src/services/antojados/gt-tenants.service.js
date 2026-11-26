"use strict";
/**
 * ════════════════════════════════════════════════════════════════
 * CONTRATO OPERACIONAL — CONFIGURACIÓN Y SEGURIDAD | ANTOJADOS API
 * ────────────────────────────────────────────────────────────────
 * DOMINIO:            Operaciones
 * MODULE → AREA:      Operaciones → Configuración y Seguridad
 * COMPONENT:          gt-tenants.service (Antojados API)
 * ────────────────────────────────────────────────────────────────
 * FUNCIONES:          - Listar tenants sponsor
 *                      - Consultar detalle de tenant
 *                      - Activar/suspender/reactivar tenant
 *                      - Listar expediente de tenant
 *                      - Revisar documento de expediente
 * ────────────────────────────────────────────────────────────────
 * ENTRADA:            - GT API vía /cuentas/tenants
 * SALIDA:             - Tenants, detalle, suspensiones y expediente
 * ────────────────────────────────────────────────────────────────
 * TRANSVERSAL:        GT UI → GT API → Antojados API →
 *                      gtTenantsResolver → Tablas: sys_instancia,
 *                      biz_tenants, soc_places,
 *                      biz_tenant_suspensions,
 *                      biz_tenant_expediente_documents,
 *                      sys_audit_log
 * ════════════════════════════════════════════════════════════════
 */
const gtTenantsResolver = require("./gt-tenantsResolver");
const {
  mapTenantList,
  mapTenantDetail,
  mapActivateTenantResult,
  mapSuspendTenantResult,
  mapReactivateTenantResult,
  mapTenantExpedienteList,
  mapReviewTenantExpedienteResult,
} = require("./gt-tenantsMapper");

async function listTenants(payload) {
  return mapTenantList(await gtTenantsResolver.listTenants(payload));
}

async function getTenant(sponsorBizId) {
  return mapTenantDetail(await gtTenantsResolver.getTenant(sponsorBizId));
}

async function activateTenant(sponsorBizId, operatorId) {
  return mapActivateTenantResult(
    await gtTenantsResolver.activateTenant(sponsorBizId, operatorId),
  );
}

async function suspendTenant(sponsorBizId, payload) {
  return mapSuspendTenantResult(
    await gtTenantsResolver.suspendTenant(sponsorBizId, payload),
  );
}

async function reactivateTenant(sponsorBizId, operatorId) {
  return mapReactivateTenantResult(
    await gtTenantsResolver.reactivateTenant(sponsorBizId, operatorId),
  );
}

async function listTenantExpediente(sponsorBizId, payload) {
  return mapTenantExpedienteList(
    await gtTenantsResolver.listTenantExpediente(sponsorBizId, payload),
  );
}

async function reviewTenantExpedienteDocument(sponsorBizId, documentId, payload) {
  return mapReviewTenantExpedienteResult(
    await gtTenantsResolver.reviewTenantExpedienteDocument(sponsorBizId, documentId, payload),
  );
}

module.exports = {
  listTenants,
  getTenant,
  activateTenant,
  suspendTenant,
  reactivateTenant,
  listTenantExpediente,
  reviewTenantExpedienteDocument,
};
