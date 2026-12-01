'use strict';

const crypto = require('node:crypto');
const { GoogleAuth } = require('google-auth-library');
const { getPool, sql } = require('../../db');

const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/firebase.messaging'] });

async function claim(leaseId) {
  const result = await getPool('antojados').request()
    .input('lease_id', sql.UniqueIdentifier, leaseId)
    .execute('antojados_core.sp_push_claim');
  return result.recordset;
}

async function complete(leaseId, row, outcome) {
  await getPool('antojados').request()
    .input('lease_id', sql.UniqueIdentifier, leaseId)
    .input('message_id', sql.NVarChar(64), row.message_id)
    .input('token_hash', sql.Binary(32), row.token_hash)
    .input('session_hash', sql.Binary(32), row.session_hash)
    .input('outcome', sql.NVarChar(10), outcome)
    .execute('antojados_core.sp_push_complete');
}

async function send(projectId, token) {
  const client = await auth.getClient();
  const accessToken = await client.getAccessToken();
  if (!accessToken.token) throw new Error('No se pudo obtener autorización para FCM.');
  const response = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: {
      token,
      notification: { title: 'AntojadosMX', body: 'Tienes un mensaje nuevo.' },
      android: { priority: 'high', ttl: '3600s' },
      apns: {
        headers: { 'apns-expiration': String(Math.floor(Date.now() / 1000) + 3600) },
        payload: { aps: { sound: 'default' } },
      },
    } }),
    signal: AbortSignal.timeout(8000),
  });
  if (response.ok) return 'sent';
  const payload = await response.json().catch(() => null);
  const errorCode = payload?.error?.details?.find(item =>
    item['@type'] === 'type.googleapis.com/google.firebase.fcm.v1.FcmError')?.errorCode;
  if (errorCode === 'UNREGISTERED') return 'invalid';
  console.error('[tribu-push] FCM rechazó el envío:', response.status, errorCode || 'sin código FCM');
  return [401, 403, 429].includes(response.status) || response.status >= 500 ? 'retry' : 'failed';
}

async function processBatch(projectId) {
  const leaseId = crypto.randomUUID();
  const rows = await claim(leaseId);
  for (const row of rows) {
    let outcome;
    try {
      outcome = await send(projectId, row.token);
    } catch (error) {
      console.error('[tribu-push] Falló autorización o comunicación con FCM:', error.name);
      outcome = 'retry';
    }
    await complete(leaseId, row, outcome);
  }
}

function start() {
  if (process.env.AMX_TRIBE_PUSH_ENABLED !== 'true') return;
  const projectId = process.env.AMX_FIREBASE_PROJECT_ID;
  if (!projectId || !/^[a-z0-9][a-z0-9-]{4,62}$/.test(projectId)) {
    throw new Error('AMX_FIREBASE_PROJECT_ID es obligatorio para activar push.');
  }
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await processBatch(projectId);
    } catch (error) {
      console.error('[tribu-push] Falló el procesamiento de la cola:', error.message);
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(tick, 5000);
  timer.unref();
}

module.exports = { start, send, processBatch };
