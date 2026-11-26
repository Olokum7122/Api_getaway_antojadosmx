#!/usr/bin/env node
'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { getPool, connectAll } = require('../src/db');

async function main() {
  await connectAll();
  const pool = getPool('antojados');

  console.log('=== 1. TABLAS OPERATION REQUEST ===');
  const tables = await pool.request().query(`
    SELECT t.name, SUM(p.rows) AS rows_count
    FROM sys.tables t
    JOIN sys.partitions p ON p.object_id = t.object_id AND p.index_id IN (0,1)
    WHERE t.schema_id = SCHEMA_ID('antojados_core')
      AND (t.name LIKE '%operation_request%' OR t.name LIKE '%operation_item%' OR t.name LIKE '%catalog%' OR t.name LIKE '%package%')
    GROUP BY t.name
    ORDER BY t.name
  `);
  console.log(JSON.stringify(tables.recordset, null, 2));

  console.log('=== 2. TABLAS CHECKED/CATALOGO ===');
  const all = await pool.request().query(`
    SELECT t.name
    FROM sys.tables t
    WHERE t.schema_id = SCHEMA_ID('antojados_core')
      AND (t.name LIKE '%checked%' OR t.name LIKE '%sponsor_module%' OR t.name LIKE '%operation%')
    ORDER BY t.name
  `);
  console.log(all.recordset.map((r) => r.name).join('\n'));

  console.log('=== 3. SPS OPERATION REQUEST ===');
  const sps = await pool.request().query(`
    SELECT p.name
    FROM sys.procedures p
    WHERE p.schema_id = SCHEMA_ID('antojados_core')
      AND (p.name LIKE '%operation%' OR p.name LIKE '%subscription%' OR p.name LIKE '%suscripcion%' OR p.name LIKE '%catalog%')
    ORDER BY p.name
  `);
  console.log(sps.recordset.map((r) => r.name).join('\n'));
}

main().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });