#!/usr/bin/env node
'use strict';
/**
 * ════════════════════════════════════════════════════════════════
 * MIGRACIÓN CONTROLADA — MODULOS → SUSCRIPCIONES (Mi Chamba)
 * ────────────────────────────────────────────────────────────────
 * DOMINIO:            Operaciones
 * PROPÓSITO:          Renombrar registros de metadata de Dimensions
 *                     cuyo código/label diga MODULOS → SUSCRIPCIONES,
 *                     conservando IDs (dimension_id, location_id).
 *
 * ALCANCE:
 *   - antojados_core.sys_dimension
 *   - antojados_core.sys_dimension_location_template
 *   - sys_dimension_location_checked NO almacena code/label;
 *     se rematerializa desde template.
 *
 * SEGURIDAD:
 *   - Por defecto SOLO DRY RUN (--apply para ejecutar).
 *   - Idempotente: REPLACE no afecta filas sin MODULOS.
 *
 * USO:
 *   node migrate-modulos-to-suscripciones.js              # dry-run
 *   node migrate-modulos-to-suscripciones.js --apply      # ejecutar
 * ════════════════════════════════════════════════════════════════
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { getPool, sql, connectAll } = require('../src/db');

const APPLY = process.argv.includes('--apply');

async function snapshotModulos(pool) {
  const dims = await pool.request().query(`
    SELECT dimension_id, dimension_code, dimension_name
    FROM antojados_core.sys_dimension
    WHERE dimension_code LIKE '%MODULOS%'
       OR dimension_name LIKE '%Módulos%'
       OR dimension_name LIKE '%Modulos%'
  `);

  const templates = await pool.request().query(`
    SELECT template_location_id, template_code, scope_type, code, label, component_code
    FROM antojados_core.sys_dimension_location_template
    WHERE code LIKE '%MODULOS%'
       OR label LIKE '%Módulos%'
       OR label LIKE '%Modulos%'
       OR component_code LIKE '%MODULOS%'
  `);

  return { dims: dims.recordset, templates: templates.recordset };
}

async function applyRenames(pool) {
  const dimRes = await pool.request().query(`
    UPDATE antojados_core.sys_dimension
    SET dimension_code = REPLACE(dimension_code, 'MODULOS', 'SUSCRIPCIONES'),
        dimension_name = REPLACE(REPLACE(dimension_name, 'Módulos', 'Suscripciones'), 'Modulos', 'Suscripciones'),
        updated_at = SYSUTCDATETIME()
    WHERE dimension_code LIKE '%MODULOS%'
       OR dimension_name LIKE '%Módulos%'
       OR dimension_name LIKE '%Modulos%'
  `);

  const tplRes = await pool.request().query(`
    UPDATE antojados_core.sys_dimension_location_template
    SET code = REPLACE(code, 'MODULOS', 'SUSCRIPCIONES'),
        label = REPLACE(REPLACE(label, 'Módulos', 'Suscripciones'), 'Modulos', 'Suscripciones'),
        component_code = REPLACE(component_code, 'MODULOS', 'SUSCRIPCIONES'),
        updated_at = SYSUTCDATETIME()
    WHERE code LIKE '%MODULOS%'
       OR label LIKE '%Módulos%'
       OR label LIKE '%Modulos%'
       OR component_code LIKE '%MODULOS%'
  `);

  return {
    dimensions_updated: Number(dimRes.rowsAffected[0] || 0),
    templates_updated: Number(tplRes.rowsAffected[0] || 0),
  };
}

async function main() {
  await connectAll();
  const pool = getPool('antojados');

  const before = await snapshotModulos(pool);

  console.log('==========================================');
  console.log(`MIGRACIÓN MODULOS → SUSCRIPCIONES [${APPLY ? 'APLICAR' : 'DRY RUN'}]`);
  console.log('==========================================');
  console.log(`Dimensiones con MODULOS : ${before.dims.length}`);
  for (const row of before.dims) {
    console.log(`  - ${row.dimension_code} | ${row.dimension_name}`);
  }
  console.log(`Templates con MODULOS   : ${before.templates.length}`);
  for (const row of before.templates) {
    console.log(`  - [${row.template_code}/${row.scope_type}] ${row.code} | ${row.label} | ${row.component_code || ''}`);
  }

  if (before.dims.length === 0 && before.templates.length === 0) {
    console.log('\nNo hay registros MODULOS. Nada que migrar.');
    return;
  }

  if (!APPLY) {
    console.log('\nDRY RUN: no se modificó nada. Usa --apply para ejecutar.');
    return;
  }

  const result = await applyRenames(pool);
  console.log('\nRESULTADO:');
  console.log(`  sys_dimension actualizadas               : ${result.dimensions_updated}`);
  console.log(`  sys_dimension_location_template actualiz : ${result.templates_updated}`);

  const after = await snapshotModulos(pool);
  console.log(`\nVERIFICACIÓN POST-MIGRACIÓN: ${after.dims.length + after.templates.length} registros con MODULOS restantes.`);
}

main().catch((err) => {
  console.error('ERROR:', err.message);
  process.exit(1);
});