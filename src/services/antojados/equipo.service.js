'use strict';
/**
 * ════════════════════════════════════════════════════════════════
 * CONTRATO OPERACIONAL — CONFIGURACIÓN Y SEGURIDAD | ANTOJADOS API
 * ────────────────────────────────────────────────────────────────
 * DOMINIO:            Operaciones
 * MODULE → AREA:      Operaciones → Configuración y Seguridad
 * COMPONENT:          equipo.service (Antojados API)
 * ────────────────────────────────────────────────────────────────
 * FUNCIONES:          - Tenant por user_id
 *                      - Listar perfiles, usuarios e invitaciones
 *                      - Actualizar perfil / revocar usuario
 *                      - Generar/redimir invitaciones
 *                      - Asignaciones de permisos por tenant_user
 *                      - Transferir Admin General
 *                      - Solicitar/listar cambios de Admin General
 * ────────────────────────────────────────────────────────────────
 * ENTRADA:            - GT API vía /equipo/*
 * SALIDA:             - Equipo, perfiles, invitaciones,
 *                        asignaciones y admin change requests
 * ────────────────────────────────────────────────────────────────
 * SPs que consume (indirecto vía equipoResolver):
 *                      - sp_biz_tenant_user_component_permissions_get_grid
 *                      - sp_biz_tenant_user_component_permissions_replace
 *                      - sp_biz_tenant_user_component_permissions_seed_admin_general
 *                      - sp_biz_transferir_admin_general
 * TABLAS:             - biz_tenants, biz_tenant_profiles,
 *                      biz_tenant_users, biz_tenant_invitations,
 *                      biz_tenant_user_components, sys_instancia,
 *                      auth_identities,
 *                      biz_tenant_admin_change_requests
 * ────────────────────────────────────────────────────────────────
 * TRANSVERSAL:        GT UI → GT API → Antojados API → Service →
 *                      Resolver → SPs/Tablas
 * ════════════════════════════════════════════════════════════════
 */
const resolver = require('./equipoResolver');
const mapper = require('./equipoMapper');

async function getTenantByUserId(user_id) {
  const row = await resolver.getTenantByUserId(user_id);
  return row ? mapper.mapTenantContext(row) : null;
}

async function listPerfiles(instance_id) {
  return mapper.mapList(await resolver.listPerfiles(instance_id), mapper.mapPerfil);
}

async function listUsuarios(instance_id) {
  return mapper.mapList(await resolver.listUsuarios(instance_id), mapper.mapUsuario);
}

async function updateUsuarioPerfil(tenant_user_id, profile_id) {
  return resolver.updateUsuarioPerfil(tenant_user_id, profile_id);
}

async function revocarUsuario(tenant_user_id) {
  return resolver.revocarUsuario(tenant_user_id);
}

async function generarInvitacion(input) {
  return mapper.mapInvitacion(await resolver.generarInvitacion(input));
}

async function updateInvitacion(id, payload) {
  return resolver.updateInvitacion(id, payload);
}

async function deleteInvitacion(id) {
  return resolver.deleteInvitacion(id);
}

async function listInvitacionesPendientes(instance_id) {
  return mapper.mapList(await resolver.listInvitacionesPendientes(instance_id), mapper.mapInvitacion);
}

async function getInvitacion(invite_code) {
  const row = await resolver.getInvitacion(invite_code);
  return row ? mapper.mapInvitacion(row) : null;
}

async function redimirInvitacion(payload) {
  return resolver.redimirInvitacion(payload);
}

async function getAsignaciones(tenant_user_id) {
  return mapper.mapList(await resolver.getAsignaciones(tenant_user_id), mapper.mapAsignacion);
}

async function setAsignaciones(tenant_user_id, details) {
  return mapper.mapInsertedResult(await resolver.setAsignaciones(tenant_user_id, details));
}

async function seedAsignaciones(tenant_user_id, force = false) {
  return mapper.mapSeedResult(await resolver.seedAsignaciones(tenant_user_id, force));
}

async function transferirAdminGeneral(payload) {
  return mapper.mapTransferResult(await resolver.transferirAdminGeneral(payload));
}

async function transferirAdminGeneralPerfil(payload) {
  return resolver.transferirAdminGeneralPerfil(payload);
}

async function requestAdminGeneralChange(payload) {
  return mapper.mapAdminChangeRequest(await resolver.requestAdminGeneralChange(payload));
}

async function listAdminGeneralChangeRequests(filters) {
  return mapper.mapList(await resolver.listAdminGeneralChangeRequests(filters), mapper.mapAdminChangeRequest);
}

module.exports = {
  getTenantByUserId,
  listPerfiles,
  listUsuarios,
  updateUsuarioPerfil,
  revocarUsuario,
  generarInvitacion,
  updateInvitacion,
  deleteInvitacion,
  listInvitacionesPendientes,
  getInvitacion,
  redimirInvitacion,
  getAsignaciones,
  setAsignaciones,
  seedAsignaciones,
  transferirAdminGeneral,
  transferirAdminGeneralPerfil,
  requestAdminGeneralChange,
  listAdminGeneralChangeRequests,
};
