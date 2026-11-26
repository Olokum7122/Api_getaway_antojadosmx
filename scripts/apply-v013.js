#!/usr/bin/env node
'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const { getPool, connectAll } = require('../src/db');

const file = process.argv[2];
if (!file) { console.error('Usage: node apply-v013.js <archivo.sql>'); process.exit(1); }

async function main() {
  await connectAll();
  const pool = getPool('antojados');
  const sqlText = fs.readFileSync(file, 'utf8');
  const batches = sqlText
    .split(/^\s*GO\s*$/im)
    .map((b) => b.trim())
    .filter(Boolean);
  for (let i = 0; i < batches.length; i++) {
    try {
      await pool.request().batch(batches[i]); // batch() no bindea @vars
      console.log(`Batch ${i + 1} OK`);
    } catch (e) {
      console.error(`Batch ${i + 1} ERROR:`, e.message);
    }
  }
}
main().catch((e) => { console.error('ERROR INICIAL:', e.message); process.exit(1); });