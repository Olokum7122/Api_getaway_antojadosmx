'use strict';

const { randomUUID } = require('node:crypto');
const { getPool, sql } = require('../../db');

const ownerTenant = '8c413b24-02ba-4873-bc8b-25ed700ef7cf';

function invalid(message, status = 400) {
  return Object.assign(new Error(message), { status, code: 'GT_LOCATION_INVALID' });
}

function required(value, label, max) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw invalid(`${label} es obligatorio y no debe exceder ${max} caracteres.`);
  }
  return value.trim();
}

function instanceInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.isActive !== 'boolean') {
    throw invalid('El estado de la instancia es obligatorio.');
  }
  return {
    code: required(input.code, 'Código', 100),
    name: required(input.name, 'Nombre', 300),
    isActive: input.isActive,
  };
}

function validateAreas(areas) {
  if (!Array.isArray(areas) || !areas.length || areas.length > 1000) throw invalid('Selecciona al menos un área válida.');
  const ids = new Set();
  const codes = new Set();
  return areas.map(area => {
    if (!area || typeof area !== 'object') throw invalid('Área inválida.');
    const IK = required(area.IK, 'IK', 120);
    const PC = required(area.PC, 'PC', 120);
    const DIM_CODE = required(area.DIM_CODE, 'DIM_CODE', 200);
    const LABEL = required(area.LABEL, 'LABEL', 300);
    if (!/^[a-z0-9]+(?:_[a-z0-9]+)+$/.test(DIM_CODE) || ids.has(IK) || codes.has(DIM_CODE)) {
      throw invalid('El snapshot contiene códigos inválidos o duplicados.');
    }
    ids.add(IK);
    codes.add(DIM_CODE);
    return { IK, PC, DIM_CODE, LABEL };
  });
}

function createLocationService({ getDatabase = () => getPool('antojados'), sqlTypes = sql } = {}) {
  function request() {
    const pool = getDatabase();
    if (!pool) throw invalid('La base GT no está disponible.', 503);
    return pool.request();
  }
  function withTenant() {
    return request().input('tenant', sqlTypes.NVarChar(36), ownerTenant);
  }
  function withInstance(id) {
    return withTenant().input('instance', sqlTypes.NVarChar(64), required(id, 'Instancia', 64));
  }
  async function listInstances() {
    const result = await withTenant().query(`
      SELECT location_instancia_id, instance_code, instance_name, is_active
      FROM GT_configuracion_seguridad.loc_instancias
      WHERE tenant_id = @tenant ORDER BY instance_name, instance_code;
    `);
    return result.recordset;
  }
  async function saveInstance(id, input) {
    const instance = instanceInput(input);
    const creating = id === undefined;
    const instanceId = creating ? randomUUID() : required(id, 'Instancia', 64);
    try {
      const result = await withInstance(instanceId)
        .input('code', sqlTypes.NVarChar(100), instance.code)
        .input('name', sqlTypes.NVarChar(300), instance.name)
        .input('active', sqlTypes.Bit, instance.isActive)
        .input('creating', sqlTypes.Bit, creating)
        .query(`
          DECLARE @now datetime2(7) = SYSUTCDATETIME();
          IF @creating = 1
            INSERT GT_configuracion_seguridad.loc_instancias
              (location_instancia_id, tenant_id, instance_code, instance_name, is_active, created_at, updated_at)
            VALUES (@instance, @tenant, @code, @name, @active, @now, @now);
          ELSE
          BEGIN
            UPDATE GT_configuracion_seguridad.loc_instancias
            SET instance_code = @code, instance_name = @name, is_active = @active, updated_at = @now
            WHERE location_instancia_id = @instance AND tenant_id = @tenant;
            IF @@ROWCOUNT <> 1 THROW 51630, N'Instancia no encontrada.', 1;
          END;
          SELECT location_instancia_id, instance_code, instance_name, is_active
          FROM GT_configuracion_seguridad.loc_instancias
          WHERE location_instancia_id = @instance AND tenant_id = @tenant;
        `);
      if (result.recordset.length !== 1) throw invalid('No fue posible obtener la instancia guardada.', 500);
      return result.recordset[0];
    } catch (error) {
      if (Number(error.number) === 51630) throw invalid('Instancia no encontrada.', 404);
      if ([2601, 2627].includes(Number(error.number))) throw invalid('Ya existe una instancia con ese código.', 409);
      throw error;
    }
  }
  async function listAreas(id) {
    const result = await withInstance(id).query(`
      IF NOT EXISTS (SELECT 1 FROM GT_configuracion_seguridad.loc_instancias WHERE location_instancia_id = @instance AND tenant_id = @tenant)
        THROW 51630, N'Instancia no encontrada.', 1;
      SELECT a.area_location_id, a.ik, a.pc, a.dim_code, a.label, a.is_active
      FROM GT_configuracion_seguridad.loc_area_template a
      WHERE a.location_instancia_id = @instance ORDER BY a.label, a.ik;
    `).catch(error => {
      if (Number(error.number) === 51630) throw invalid('Instancia no encontrada.', 404);
      throw error;
    });
    return result.recordset;
  }
  async function saveAreas(id, areas) {
    const validated = validateAreas(areas);
    try {
      await withInstance(id).input('areas', sqlTypes.NVarChar(sqlTypes.MAX), JSON.stringify(validated)).query(`
        SET XACT_ABORT ON;
        BEGIN TRY
          BEGIN TRANSACTION;
          IF NOT EXISTS (SELECT 1 FROM GT_configuracion_seguridad.loc_instancias WITH (UPDLOCK, HOLDLOCK)
            WHERE location_instancia_id = @instance AND tenant_id = @tenant AND is_active = 1)
            THROW 51630, N'Instancia no encontrada o inactiva.', 1;
          DECLARE @incoming table (ik nvarchar(120) NOT NULL PRIMARY KEY, pc nvarchar(120) NOT NULL,
                                   dim_code nvarchar(200) NOT NULL UNIQUE, label nvarchar(300) NOT NULL);
          INSERT @incoming SELECT ik, pc, dim_code, label FROM OPENJSON(@areas) WITH
            (ik nvarchar(120) '$.IK', pc nvarchar(120) '$.PC', dim_code nvarchar(200) '$.DIM_CODE', label nvarchar(300) '$.LABEL');
          IF EXISTS (SELECT 1 FROM @incoming n JOIN GT_configuracion_seguridad.loc_area_template a WITH (UPDLOCK, HOLDLOCK)
            ON a.location_instancia_id = @instance AND a.dim_code = n.dim_code AND a.ik <> n.ik)
            THROW 51631, N'El código de área ya pertenece a otro identificador.', 1;
          DECLARE @now datetime2(7) = SYSUTCDATETIME();
          UPDATE a SET pc = n.pc, dim_code = n.dim_code, label = n.label, updated_at = @now
          FROM GT_configuracion_seguridad.loc_area_template a JOIN @incoming n ON n.ik = a.ik
          WHERE a.location_instancia_id = @instance;
          INSERT GT_configuracion_seguridad.loc_area_template
            (area_location_id, location_instancia_id, ik, pc, dim_code, label, is_active, created_at, updated_at)
          SELECT CONVERT(nvarchar(36), NEWID()), @instance, n.ik, n.pc, n.dim_code, n.label, 1, @now, @now
          FROM @incoming n WHERE NOT EXISTS (
            SELECT 1 FROM GT_configuracion_seguridad.loc_area_template a WITH (UPDLOCK, HOLDLOCK)
            WHERE a.location_instancia_id = @instance AND a.ik = n.ik);
          COMMIT TRANSACTION;
        END TRY
        BEGIN CATCH
          IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
          THROW;
        END CATCH;
      `);
    } catch (error) {
      if (Number(error.number) === 51630) throw invalid('Instancia no encontrada o inactiva.', 404);
      if ([51631, 2601, 2627].includes(Number(error.number))) throw invalid('Conflicto en los identificadores de las áreas.', 409);
      throw error;
    }
    return listAreas(id);
  }
  async function updateArea(id, areaId, input) {
    if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.isActive !== 'boolean') {
      throw invalid('El estado del área es obligatorio.');
    }
    const label = required(input.label, 'Nombre del área', 300);
    try {
      const result = await withInstance(id)
        .input('area', sqlTypes.NVarChar(120), required(areaId, 'Área', 120))
        .input('label', sqlTypes.NVarChar(300), label)
        .input('active', sqlTypes.Bit, input.isActive)
        .query(`
          UPDATE a SET label = @label, is_active = @active, updated_at = SYSUTCDATETIME()
          FROM GT_configuracion_seguridad.loc_area_template a
          JOIN GT_configuracion_seguridad.loc_instancias i ON i.location_instancia_id = a.location_instancia_id
          WHERE a.area_location_id = @area AND a.location_instancia_id = @instance AND i.tenant_id = @tenant;
          IF @@ROWCOUNT <> 1 THROW 51630, N'Área no encontrada.', 1;
          SELECT area_location_id, ik, pc, dim_code, label, is_active
          FROM GT_configuracion_seguridad.loc_area_template
          WHERE area_location_id = @area AND location_instancia_id = @instance;
        `);
      if (result.recordset.length !== 1) throw invalid('No fue posible obtener el área guardada.', 500);
      return result.recordset[0];
    } catch (error) {
      if (Number(error.number) === 51630) throw invalid('Área no encontrada.', 404);
      throw error;
    }
  }
  return { listInstances, createInstance: input => saveInstance(undefined, input), updateInstance: saveInstance, listAreas, saveAreas, updateArea };
}

module.exports = { createLocationService, instanceInput, validateAreas, ownerTenant };
