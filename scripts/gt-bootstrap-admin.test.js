'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { bootstrap, validateInput, validateAreas } = require('./gt-bootstrap-admin');

const input = { employeeNumber: 'E001', displayName: 'Empleado GT', username: 'admin', hiredOn: '2026-01-02' };
const areas = ['locaciones', 'accesos', 'seguridad'].map(name => ({
  IK: `AREA-${name}`, PC: 'MOD-CONFIG', DIM_CODE: `configuracion_seguridad_${name}`, LABEL: name,
}));

test('validates required fields and actual calendar dates', () => {
  assert.deepEqual(validateInput(input), input);
  assert.throws(() => validateInput({ ...input, hiredOn: '2026-02-30' }), /fecha de ingreso/);
  assert.throws(() => validateInput({ ...input, username: '' }), /Usuario GT/);
});

test('bootstrap binds the approved snapshot and applies atomic guards', async () => {
  const values = {};
  let query;
  const pool = { request: () => ({
    input(name, _type, value) { values[name] = value; return this; },
    async query(text) { query = text; return { recordset: [{ areaCount: 0 }] }; },
  }) };
  const sqlTypes = { NVarChar: size => size, Date: 'date', MAX: -1 };
  const hash = `scrypt$32768$8$1$${'a'.repeat(32)}$${'b'.repeat(64)}`;
  assert.equal(await bootstrap(pool, input, hash, areas, sqlTypes), 0);
  assert.equal(values.username, 'admin');
  assert.equal(values.passwordHash, hash);
  assert.match(query, /BEGIN TRANSACTION/);
  assert.match(query, /sp_getapplock/);
  assert.match(query, /sec_users WITH \(TABLOCKX, HOLDLOCK\)/);
  assert.match(query, /ROLLBACK TRANSACTION/);
  assert.match(query, /FROM GT_configuracion_seguridad\.loc_area_template/);
  assert.match(query, /INSERT GT_configuracion_seguridad\.loc_area_template/);
  assert.match(query, /OPENJSON\(@areasJson\)/);
  assert.deepEqual(JSON.parse(values.areasJson), areas);
  await assert.rejects(bootstrap(pool, input, 'scrypt$32768$8$1$hash', areas, sqlTypes), /Hash/);
});

test('rejects incomplete, duplicate, malformed and oversized snapshots', () => {
  assert.deepEqual(validateAreas(areas), areas);
  assert.throws(() => validateAreas([]), /vacío/);
  assert.throws(() => validateAreas(areas.slice(0, 2)), /Falta/);
  assert.throws(() => validateAreas([...areas, areas[0]]), /duplicadas/);
  assert.throws(() => validateAreas([{ ...areas[0], LABEL: 'x'.repeat(301) }, ...areas.slice(1)]), /LABEL/);
  assert.throws(() => validateAreas([{ ...areas[0], DIM_CODE: 'BAD' }, ...areas.slice(1)]), /DIM_CODE/);
});

test('real GT drawer snapshot is suitable for the explicitly approved initial template', async () => {
  const file = path.resolve(__dirname, '../../../Atlx_GT_AntojadosMx/src/domain/gtAreaScanner.js');
  const { scanDrawerAreas } = await import(pathToFileURL(file).href);
  const snapshot = validateAreas(scanDrawerAreas());
  assert.equal(snapshot.length, 15);
  assert.equal(new Set(snapshot.map(row => row.DIM_CODE)).size, 15);
});
