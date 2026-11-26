'use strict';

const { randomUUID } = require('node:crypto');
const { getPool, sql } = require('../../db');

const permissions = new Set([
  'PERMISO.CONSULTAR', 'PERMISO.EDITAR', 'PERMISO.APROBAR',
  'PERMISO.AUTORIZAR', 'PERMISO.EJECUTAR',
]);

function error(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

function text(value, name, maxLength) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
    throw error(400, 'GT_PROFILE_INVALID', `${name} es obligatorio y no debe exceder ${maxLength} caracteres.`);
  }
  return value.trim();
}

function validateProfile(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw error(400, 'GT_PROFILE_INVALID', 'El perfil es obligatorio.');
  }
  const code = text(input.code, 'Código', 120);
  const name = text(input.name, 'Nombre', 240);
  if (typeof input.isActive !== 'boolean') {
    throw error(400, 'GT_PROFILE_INVALID', 'El estado del perfil es obligatorio.');
  }
  if (!Array.isArray(input.permissions) || input.permissions.some(item => !permissions.has(item)) ||
      new Set(input.permissions).size !== input.permissions.length) {
    throw error(400, 'GT_PROFILE_INVALID', 'Los permisos deben ser únicos y pertenecer al catálogo GT.');
  }
  return { code, name, isActive: input.isActive, permissions: [...input.permissions] };
}

function createProfileService({ getDatabase = () => getPool('antojados'), sqlTypes = sql } = {}) {
  function request() {
    const pool = getDatabase();
    if (!pool) throw error(503, 'GT_DATABASE_UNAVAILABLE', 'La base de datos de GT no está disponible.');
    return pool.request();
  }

  async function list() {
    const result = await request().query(`
      SELECT r.RoleId, r.Code, r.Name, r.IsActive, p.action_code
      FROM GT_configuracion_seguridad.sec_roles r
      LEFT JOIN GT_configuracion_seguridad.sec_role_permissions p
        ON p.role_id = r.RoleId AND p.is_active = 1
      ORDER BY r.Name, r.RoleId, p.action_code;
    `);
    const profiles = new Map();
    for (const row of result.recordset) {
      if (!profiles.has(row.RoleId)) {
        profiles.set(row.RoleId, {
          id: row.RoleId, code: row.Code, name: row.Name,
          isActive: Boolean(row.IsActive), permissions: [],
        });
      }
      if (row.action_code) profiles.get(row.RoleId).permissions.push(row.action_code);
    }
    return [...profiles.values()];
  }

  async function save(input, id) {
    const profile = validateProfile(input);
    const creating = id === undefined;
    const roleId = creating ? randomUUID() : text(id, 'Identificador', 120);
    try {
      await request()
        .input('id', sqlTypes.NVarChar(120), roleId)
        .input('code', sqlTypes.NVarChar(120), profile.code)
        .input('name', sqlTypes.NVarChar(240), profile.name)
        .input('active', sqlTypes.Bit, profile.isActive)
        .input('creating', sqlTypes.Bit, creating)
        .input('permissions', sqlTypes.NVarChar(sqlTypes.MAX), JSON.stringify(profile.permissions))
        .query(`
          SET XACT_ABORT ON;
          BEGIN TRY
            BEGIN TRANSACTION;
            DECLARE @now datetime2(7) = SYSUTCDATETIME();
            IF @creating = 1
              INSERT GT_configuracion_seguridad.sec_roles (RoleId, Code, Name, IsActive, CreatedAt, UpdatedAt)
              VALUES (@id, @code, @name, @active, @now, @now);
            ELSE
            BEGIN
              UPDATE GT_configuracion_seguridad.sec_roles WITH (UPDLOCK, HOLDLOCK)
              SET Code = @code, Name = @name, IsActive = @active, UpdatedAt = @now
              WHERE RoleId = @id;
              IF @@ROWCOUNT <> 1 THROW 51620, N'Perfil no encontrado.', 1;
            END;
            UPDATE GT_configuracion_seguridad.sec_role_permissions
            SET is_active = CASE WHEN action_code IN (SELECT value FROM OPENJSON(@permissions)) THEN 1 ELSE 0 END,
                updated_at = @now
            WHERE role_id = @id;
            INSERT GT_configuracion_seguridad.sec_role_permissions
              (role_id, action_code, is_active, created_at, updated_at)
            SELECT @id, j.value, 1, @now, @now FROM OPENJSON(@permissions) j
            WHERE NOT EXISTS (
              SELECT 1 FROM GT_configuracion_seguridad.sec_role_permissions p
              WHERE p.role_id = @id AND p.action_code = j.value
            );
            COMMIT TRANSACTION;
          END TRY
          BEGIN CATCH
            IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
            THROW;
          END CATCH;
        `);
    } catch (cause) {
      if (Number(cause.number) === 51620) throw error(404, 'GT_PROFILE_NOT_FOUND', 'Perfil no encontrado.');
      if ([2601, 2627].includes(Number(cause.number))) throw error(409, 'GT_PROFILE_CONFLICT', 'Ya existe un perfil con ese código.');
      throw cause;
    }
    return { id: roleId, ...profile };
  }

  return { list, create: input => save(input), update: (id, input) => save(input, id) };
}

module.exports = { createProfileService, validateProfile };
