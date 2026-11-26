#!/usr/bin/env node
'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { getPool, connectAll } = require('../src/db');

const TABLES = [
  'biz_tenant_catalog_items',
  'sys_sponsor_module_operation_request',
  'sys_sponsor_module_operation_item',
];

async function main() {
  await connectAll();
  const pool = getPool('antojados');
  for (const t of TABLES) {
    const cols = await pool.request().input('t', require('mssql').NVarChar(200), t).query(`
      SELECT c.name, ty.name AS type_name, c.max_length, c.is_nullable
      FROM sys.columns c
      JOIN sys.types ty ON ty.user_type_id = c.user_type_id
      WHERE c.object_id = OBJECT_ID(N'antojados_core.' + QUOTENAME(@t))
      ORDER BY c.column_id
    `);
    console.log(`=== ${t} ===`);
    console.log(cols.recordset.map((r) => `  ${r.name} ${r.type_name}${r.max_length > 0 ? '(' + r.max_length + ')' : ''}${r.is_nullable ? ' NULL' : ''}`).join('\n'));
    console.log('');
  }
}
main().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });