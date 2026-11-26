'use strict';

const { randomUUID } = require('node:crypto');
const { getPool, sql } = require('../../db');
const { hashPassword } = require('./gt-auth-credentials');
const { ownerTenant } = require('./gt-configuration-locations');

function invalid(message, status = 400) {
  return Object.assign(new Error(message), { status, code: 'GT_USER_INVALID' });
}

function text(value, label, max) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw invalid(`${label} es obligatorio y no debe exceder ${max} caracteres.`);
  }
  return value.trim();
}

function validateInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid('Cuenta inválida.');
  const instanceId = text(input.instanceId, 'Instancia', 64);
  const employeeId = text(input.employeeId, 'Empleado', 64);
  const username = text(input.username, 'Usuario', 160);
  if (typeof input.password !== 'string' || input.password.length < 12 ||
      Buffer.byteLength(input.password, 'utf8') > 256) {
    throw invalid('La contraseña debe tener al menos 12 caracteres y no superar 256 bytes.');
  }
  return { instanceId, employeeId, username, password: input.password };
}

function createUserService({ getDatabase = () => getPool('antojados'), sqlTypes = sql, passwordHasher = hashPassword } = {}) {
  async function create(input) {
    const data = validateInput(input);
    const pool = getDatabase();
    if (!pool) throw invalid('La base GT no está disponible.', 503);
    const passwordHash = await passwordHasher(data.password);
    try {
      const result = await pool.request()
        .input('userId', sqlTypes.NVarChar(64), randomUUID())
        .input('tenant', sqlTypes.NVarChar(36), ownerTenant)
        .input('instance', sqlTypes.NVarChar(64), data.instanceId)
        .input('employee', sqlTypes.NVarChar(64), data.employeeId)
        .input('username', sqlTypes.NVarChar(160), data.username)
        .input('passwordHash', sqlTypes.NVarChar(512), passwordHash)
        .query(`
          SET XACT_ABORT ON;
          BEGIN TRY
            BEGIN TRANSACTION;
            IF NOT EXISTS (
              SELECT 1 FROM gt_antojadosmx_administracion_nomina.adm_employees e WITH (UPDLOCK, HOLDLOCK)
              JOIN GT_configuracion_seguridad.loc_instancias i WITH (UPDLOCK, HOLDLOCK)
                ON i.location_instancia_id = e.instance_id
              WHERE e.employee_id = @employee AND e.instance_id = @instance
                AND e.employment_status = N'active' AND i.is_active = 1 AND i.tenant_id = @tenant
            ) THROW 51720, N'Empleado o instancia no disponible.', 1;
            IF EXISTS (SELECT 1 FROM GT_configuracion_seguridad.sec_users WITH (UPDLOCK, HOLDLOCK)
                       WHERE EmployeeId = @employee OR UserName = @username)
              THROW 51721, N'El empleado o usuario ya tiene una cuenta.', 1;
            DECLARE @now datetime2(7) = SYSUTCDATETIME();
            INSERT GT_configuracion_seguridad.sec_users
              (UserId, EmployeeId, InstanceId, UserName, DisplayName, PasswordHash, PasswordAlgo, IsActive, CreatedAt, UpdatedAt)
            SELECT @userId, e.employee_id, e.instance_id, @username, e.display_name, @passwordHash, N'scrypt', 1, @now, @now
            FROM gt_antojadosmx_administracion_nomina.adm_employees e
            WHERE e.employee_id = @employee AND e.instance_id = @instance;
            COMMIT TRANSACTION;
            SELECT @userId AS userId, @employee AS employeeId, @instance AS instanceId, @username AS username;
          END TRY
          BEGIN CATCH
            IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
            THROW;
          END CATCH;
        `);
      if (result.recordset.length !== 1) throw invalid('No fue posible obtener la cuenta creada.', 500);
      return result.recordset[0];
    } catch (error) {
      if (Number(error.number) === 51720) throw invalid('El empleado o la instancia no están activos.', 400);
      if ([51721, 2601, 2627].includes(Number(error.number))) throw invalid('El empleado o el usuario ya tiene una cuenta.', 409);
      throw error;
    }
  }
  return { create };
}

module.exports = { createUserService, validateInput };
