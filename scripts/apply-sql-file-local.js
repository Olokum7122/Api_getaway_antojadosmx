#!/usr/bin/env node
'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const { getPool, connectAll } = require('../src/db');

const file = process.argv[2];
if (!file) { console.error('Usage: node apply-sql-file-local.js <archivo.sql>'); process.exit(1); }

async function main() {
  await connectAll();
  const pool = getPool('antojados');
  const sqlText = fs.readFileSync(file, 'utf8');
  const batches = sqlText
    .split(/^\s*GO\s*$/im)
    .map((b) => b.trim())
    .filter(Boolean);
  for (const batch of batches) {
    await pool.request().batch(batch);
  }
  console.log('SQL APLICADO:', file, `(${batches.length} batches)`);
}
main().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });