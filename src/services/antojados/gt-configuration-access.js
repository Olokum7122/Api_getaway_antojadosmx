'use strict';

const { randomUUID } = require('node:crypto');
const { getPool, sql } = require('../../db');
const { ownerTenant } = require('./gt-configuration-locations');

function failure(message, status = 400) {
  return Object.assign(new Error(message), { status, code: 'GT_ACCESS_INVALID' });
}
function identifier(value, label, max = 120) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw failure(`${label} inválido.`);
  }
  return value.trim();
}
function validateInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      typeof input.isActive !== 'boolean' || !Array.isArray(input.areaIds) || input.areaIds.length > 1000) {
    throw failure('Asignación inválida.');
  }
  const areaIds = input.areaIds.map(id => identifier(id, 'Área'));
  if (new Set(areaIds).size !== areaIds.length) throw failure('Áreas duplicadas.');
  return {
    employeeId: identifier(input.employeeId, 'Empleado', 64),
    profileId: identifier(input.profileId, 'Perfil'),
    isActive: input.isActive,
    areaIds,
  };
}

function createAccessService({ getDatabase = () => getPool('antojados'), sqlTypes = sql } = {}) {
  function request(instanceId) {
    const pool = getDatabase();
    if (!pool) throw failure('La base GT no está disponible.', 503);
    return pool.request()
      .input('tenant', sqlTypes.NVarChar(36), ownerTenant)
      .input('instance', sqlTypes.NVarChar(64), identifier(instanceId, 'Instancia', 64));
  }
  async function list(instanceId) {
    const result = await request(instanceId).query(`
      IF NOT EXISTS (SELECT 1 FROM GT_configuracion_seguridad.loc_instancias WHERE location_instancia_id = @instance AND tenant_id = @tenant)
        THROW 51710, N'Instancia no encontrada.', 1;
      SELECT a.user_profile_access_id, a.employee_id, e.display_name AS employee_name,
             a.profile_id, r.Name AS profile_name, i.instance_name, a.is_active
      FROM GT_configuracion_seguridad.sec_user_profile_access a
      JOIN gt_antojadosmx_administracion_nomina.adm_employees e ON e.employee_id = a.employee_id AND e.instance_id = a.access_id
      JOIN GT_configuracion_seguridad.sec_roles r ON r.RoleId = a.profile_id
      JOIN GT_configuracion_seguridad.loc_instancias i ON i.location_instancia_id = a.access_id
      WHERE a.access_id = @instance AND i.tenant_id = @tenant ORDER BY e.display_name, r.Name;
    `).catch(mapError);
    return result.recordset;
  }
  async function areas(instanceId, accessId) {
    const result = await request(instanceId).input('id', sqlTypes.NVarChar(120), identifier(accessId, 'Asignación')).query(`
      IF NOT EXISTS (SELECT 1 FROM GT_configuracion_seguridad.sec_user_profile_access a
        JOIN GT_configuracion_seguridad.loc_instancias i ON i.location_instancia_id = a.access_id
        WHERE a.user_profile_access_id = @id AND a.access_id = @instance AND i.tenant_id = @tenant)
        THROW 51710, N'Asignación no encontrada.', 1;
      SELECT t.area_location_id, t.label, t.dim_code, t.is_active,
             CONVERT(bit, ISNULL(c.is_active, 0)) AS checked
      FROM GT_configuracion_seguridad.loc_area_template t
      LEFT JOIN GT_configuracion_seguridad.sec_user_area_checked c
        ON c.area_location_id = t.area_location_id AND c.location_instancia_id = t.location_instancia_id
        AND c.user_profile_access_id = @id
      WHERE t.location_instancia_id = @instance ORDER BY t.label, t.ik;
    `).catch(mapError);
    return result.recordset;
  }
  async function save(instanceId, accessId, input) {
    const data = validateInput(input);
    const creating = accessId === undefined;
    const id = creating ? randomUUID() : identifier(accessId, 'Asignación');
    await request(instanceId)
      .input('id', sqlTypes.NVarChar(120), id)
      .input('employee', sqlTypes.NVarChar(64), data.employeeId)
      .input('profile', sqlTypes.NVarChar(120), data.profileId)
      .input('active', sqlTypes.Bit, data.isActive)
      .input('creating', sqlTypes.Bit, creating)
      .input('areas', sqlTypes.NVarChar(sqlTypes.MAX), JSON.stringify(data.areaIds))
      .query(`
        SET XACT_ABORT ON;
        BEGIN TRY
          BEGIN TRANSACTION;
          IF NOT EXISTS (SELECT 1 FROM GT_configuracion_seguridad.loc_instancias WITH (UPDLOCK, HOLDLOCK)
            WHERE location_instancia_id = @instance AND tenant_id = @tenant AND is_active = 1)
            THROW 51710, N'Instancia no encontrada o inactiva.', 1;
          IF NOT EXISTS (SELECT 1 FROM gt_antojadosmx_administracion_nomina.adm_employees WITH (UPDLOCK, HOLDLOCK)
            WHERE employee_id = @employee AND instance_id = @instance
              AND (@active = 0 OR employment_status = N'active'))
            THROW 51711, N'Empleado no disponible en esta instancia.', 1;
          IF NOT EXISTS (SELECT 1 FROM GT_configuracion_seguridad.sec_roles WITH (UPDLOCK, HOLDLOCK)
            WHERE RoleId = @profile AND (@active = 0 OR IsActive = 1))
            THROW 51711, N'Perfil no disponible.', 1;
          DECLARE @selected TABLE (id nvarchar(120) PRIMARY KEY);
          INSERT @selected SELECT value FROM OPENJSON(@areas);
          IF EXISTS (SELECT 1 FROM @selected s WHERE NOT EXISTS (
            SELECT 1 FROM GT_configuracion_seguridad.loc_area_template t WITH (UPDLOCK, HOLDLOCK)
            WHERE t.area_location_id = s.id AND t.location_instancia_id = @instance AND
              (t.is_active = 1 OR EXISTS (SELECT 1 FROM GT_configuracion_seguridad.sec_user_area_checked c
                WHERE c.user_profile_access_id = @id AND c.area_location_id = t.area_location_id
                  AND c.location_instancia_id = @instance AND c.is_active = 1))))
            THROW 51711, N'Una o más áreas no están activas en la instancia.', 1;
          DECLARE @now datetime2(7) = SYSUTCDATETIME();
          IF @creating = 1
            INSERT GT_configuracion_seguridad.sec_user_profile_access
              (user_profile_access_id, access_id, employee_id, profile_id, access_mode, grants_all_access, is_active, created_at, updated_at)
            VALUES (@id, @instance, @employee, @profile, N'checked', 0, @active, @now, @now);
          ELSE
          BEGIN
            UPDATE GT_configuracion_seguridad.sec_user_profile_access
            SET is_active = @active, updated_at = @now
            WHERE user_profile_access_id = @id AND access_id = @instance AND employee_id = @employee AND profile_id = @profile;
            IF @@ROWCOUNT <> 1 THROW 51710, N'Asignación no encontrada o sus datos cambiaron.', 1;
          END;
          UPDATE c SET is_active = CASE WHEN s.id IS NULL THEN 0 ELSE 1 END, updated_at = @now
          FROM GT_configuracion_seguridad.sec_user_area_checked c
          LEFT JOIN @selected s ON s.id = c.area_location_id
          WHERE c.user_profile_access_id = @id AND c.location_instancia_id = @instance;
          INSERT GT_configuracion_seguridad.sec_user_area_checked
            (user_profile_access_id, location_instancia_id, area_location_id, is_active, created_at, updated_at)
          SELECT @id, @instance, s.id, 1, @now, @now FROM @selected s
          WHERE NOT EXISTS (SELECT 1 FROM GT_configuracion_seguridad.sec_user_area_checked c
            WHERE c.user_profile_access_id = @id AND c.area_location_id = s.id);
          COMMIT TRANSACTION;
        END TRY
        BEGIN CATCH
          IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
          THROW;
        END CATCH;
      `).catch(mapError);
    return { id };
  }
  return { list, areas, create: (instance, input) => save(instance, undefined, input), update: save };
}
function mapError(error) {
  if (Number(error.number) === 51710) throw failure('Instancia o asignación no encontrada.', 404);
  if (Number(error.number) === 51711) throw failure('Empleado, perfil o área no disponible para esta instancia.', 400);
  if ([2601, 2627].includes(Number(error.number))) throw failure('La asignación ya existe.', 409);
  throw error;
}
module.exports = { createAccessService, validateInput };
