'use strict';

const { createHash } = require('node:crypto');
const { getPool, sql } = require('../../db');

const ACTIONS = new Set([
  'PERMISO.CONSULTAR',
  'PERMISO.EDITAR',
  'PERMISO.APROBAR',
  'PERMISO.AUTORIZAR',
  'PERMISO.EJECUTAR',
]);
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const AREAS = new Set([
  'configuracion_seguridad_locaciones',
  'configuracion_seguridad_accesos',
  'configuracion_seguridad_seguridad',
  'administracion_nomina',
  'operaciones_atencion_operativa',
]);

function authError(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

function createConfigurationAuthorizer({ getDatabase = () => getPool('antojados'), sqlTypes = sql } = {}) {
  return async function authorizeConfiguration({ token, action, area }) {
    if (!ACTIONS.has(action)) {
      throw authError(500, 'GT_PERMISSION_INVALID', 'Permiso GT inválido.');
    }
    if (!AREAS.has(area)) {
      throw authError(500, 'GT_AREA_INVALID', 'Área GT inválida.');
    }
    if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) {
      throw authError(401, 'GT_SESSION_REQUIRED', 'Se requiere una sesión de GT.');
    }
    const pool = getDatabase();
    if (!pool) {
      throw authError(503, 'GT_DATABASE_UNAVAILABLE', 'La base de datos de GT no está disponible.');
    }
    const tokenHash = createHash('sha256').update(token, 'utf8').digest('hex');
    const result = await pool.request()
      .input('tokenHash', sqlTypes.NVarChar(512), tokenHash)
      .input('action', sqlTypes.NVarChar(120), action)
      .input('area', sqlTypes.NVarChar(200), area)
      .query(`
        SELECT TOP (2) s.SessionId, u.UserId, u.InstanceId,
          CASE WHEN EXISTS (
            SELECT 1
            FROM GT_configuracion_seguridad.sec_user_profile_access a
            JOIN GT_configuracion_seguridad.sec_roles r ON r.RoleId = a.profile_id
            JOIN GT_configuracion_seguridad.sec_role_permissions p ON p.role_id = r.RoleId
            JOIN GT_configuracion_seguridad.sec_user_area_checked c
              ON c.user_profile_access_id = a.user_profile_access_id
              AND c.location_instancia_id = a.access_id
            JOIN GT_configuracion_seguridad.loc_area_template area
              ON area.area_location_id = c.area_location_id
              AND area.location_instancia_id = c.location_instancia_id
            WHERE a.employee_id = u.EmployeeId AND a.access_id = u.InstanceId AND a.is_active = 1
              AND r.IsActive = 1 AND p.is_active = 1 AND p.action_code = @action
              AND c.is_active = 1 AND area.is_active = 1
              AND area.dim_code = @area
          ) THEN 1 ELSE 0 END AS allowed
        FROM GT_configuracion_seguridad.sec_sessions s
        JOIN GT_configuracion_seguridad.sec_users u ON u.UserId = s.UserId
        JOIN GT_configuracion_seguridad.loc_instancias i ON i.location_instancia_id = u.InstanceId
        JOIN gt_antojadosmx_administracion_nomina.adm_employees e
          ON e.employee_id = u.EmployeeId AND e.instance_id = u.InstanceId
        WHERE s.AccessTokenHash = @tokenHash AND s.RevokedAt IS NULL
          AND s.ExpiresAt > SYSUTCDATETIME() AND u.IsActive = 1 AND i.is_active = 1
          AND e.employment_status = N'active';
      `);
    if (result.recordset.length !== 1) {
      throw authError(401, 'GT_SESSION_REQUIRED', 'Se requiere una sesión de GT válida.');
    }

    const user = result.recordset[0];
    if (user.allowed !== 1) {
      throw authError(403, 'GT_CONFIGURATION_ACCESS_DENIED', 'No tienes permiso para esta acción en el área.');
    }
    return { userId: user.UserId, instanceId: user.InstanceId, sessionId: user.SessionId };
  };
}

function createLocationAuthorizer(options) {
  const authorize = createConfigurationAuthorizer(options);
  return ({ token, action }) => authorize({ token, action, area: 'configuracion_seguridad_locaciones' });
}

module.exports = { createConfigurationAuthorizer, createLocationAuthorizer };
