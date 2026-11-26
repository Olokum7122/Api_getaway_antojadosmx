#!/usr/bin/env node
'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { getPool, connectAll } = require('../src/db');

async function main() {
  await connectAll();
  const pool = getPool('antojados');
  const cols = await pool.request().query(`
    SELECT c.name FROM sys.columns c
    WHERE c.object_id = OBJECT_ID(N'antojados_core.sys_dimension_location_checked')
    ORDER BY c.column_id
  `);
  console.log('COLUMNAS:', cols.recordset.map((x) => x.name).join(', '));
  const rows = await pool.request().query(`SELECT * FROM antojados_core.sys_dimension_location_checked`);
  console.log('TOTAL FILAS:', rows.recordset.length);
  console.log('PRIMERA FILA:', JSON.stringify(rows.recordset[0] || null));
  const withModulos = rows.recordset.filter((r) => JSON.stringify(r).toUpperCase().includes('MODULOS'));
  console.log('FILAS CON MODULOS:', withModulos.length);
  if (withModulos[0]) console.log('EJEMPLO MODULOS:', JSON.stringify(withModulos[0]));
}
main().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });