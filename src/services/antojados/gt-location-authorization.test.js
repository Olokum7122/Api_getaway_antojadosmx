'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const test = require('node:test');
const { createConfigurationAuthorizer, createLocationAuthorizer } = require('./gt-location-authorization');

const token = 'A'.repeat(43);
const sqlTypes = { NVarChar: size => size };

function fixture(results) {
  const queries = [];
  const pool = {
    request() {
      const inputs = {};
      return {
        input(name, _type, value) { inputs[name] = value; return this; },
        async query(text) {
          queries.push({ text, inputs });
          return { recordset: results.shift() };
        },
      };
    },
  };
  return { authorize: createLocationAuthorizer({ getDatabase: () => pool, sqlTypes }), queries };
}

test('requires a valid GT token and an explicitly supported permission', async () => {
  const { authorize, queries } = fixture([]);
  await assert.rejects(authorize({ token: 'bad', action: 'PERMISO.CONSULTAR' }), { status: 401 });
  await assert.rejects(authorize({ token, action: 'PERMISO.ADMINISTRAR' }), { status: 500 });
  assert.equal(queries.length, 0);
  const unavailable = createLocationAuthorizer({ getDatabase: () => null, sqlTypes });
  await assert.rejects(unavailable({ token, action: 'PERMISO.CONSULTAR' }), { status: 503 });
});

test('rejects missing or ambiguous sessions before checking access', async () => {
  for (const sessions of [[], [{}, {}]]) {
    const { authorize, queries } = fixture([sessions]);
    await assert.rejects(authorize({ token, action: 'PERMISO.CONSULTAR' }), { status: 401 });
    assert.equal(queries.length, 1);
    assert.equal(queries[0].inputs.tokenHash, createHash('sha256').update(token).digest('hex'));
    assert.match(queries[0].text, /s\.RevokedAt IS NULL/);
    assert.match(queries[0].text, /s\.ExpiresAt > SYSUTCDATETIME\(\)/);
    assert.match(queries[0].text, /u\.IsActive = 1 AND i\.is_active = 1/);
  }
});

test('requires the requested permission and checked Locaciones area in the user instance', async () => {
  const session = { SessionId: 'session', UserId: 'user', InstanceId: 'instance' };
  const denied = fixture([[{ ...session, allowed: 0 }]]);
  await assert.rejects(denied.authorize({ token, action: 'PERMISO.EDITAR' }), { status: 403 });
  const allowed = fixture([[{ ...session, allowed: 1 }]]);
  assert.deepEqual(await allowed.authorize({ token, action: 'PERMISO.EDITAR' }), {
    userId: 'user', instanceId: 'instance', sessionId: 'session',
  });
  const access = allowed.queries[0];
  assert.equal(access.inputs.action, 'PERMISO.EDITAR');
  assert.match(access.text, /sec_user_area_checked/);
  assert.match(access.text, /a\.employee_id = u\.EmployeeId AND a\.access_id = u\.InstanceId/);
  assert.match(access.text, /area\.dim_code = @area/);
  assert.equal(access.inputs.area, 'configuracion_seguridad_locaciones');
  assert.match(access.text, /c\.is_active = 1 AND area\.is_active = 1/);
});

test('authorizes each configuration area independently and rejects unknown areas', async () => {
  for (const area of ['configuracion_seguridad_locaciones', 'configuracion_seguridad_accesos', 'configuracion_seguridad_seguridad', 'administracion_nomina']) {
    const records = [{ SessionId: 'session', UserId: 'user', InstanceId: 'instance', allowed: 1 }];
    const calls = [];
    const pool = {
      request() {
        return {
          input(name, _type, value) { calls.push([name, value]); return this; },
          async query() { return { recordset: records }; },
        };
      },
    };
    const authorize = createConfigurationAuthorizer({ getDatabase: () => pool, sqlTypes });
    await authorize({ token, action: 'PERMISO.CONSULTAR', area });
    assert.ok(calls.some(([name, value]) => name === 'area' && value === area));
    await assert.rejects(authorize({ token, action: 'PERMISO.CONSULTAR', area: 'otra' }), { status: 500 });
  }
});
