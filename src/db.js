'use strict';
/**
 * db.js — Pool Manager de Bases de Datos
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * DOMINIO:      Infraestructura — Conexiones a bases de datos SQL Server
 * RESPONSABLE:  Administrar 4 pools de conexión (GT_APP, GT_ANALYTICS,
 *               GT_INTEGRATION, GT_ANTOJADOS) y exponerlos mediante getPool(name).
 *
 * POOLS:
 *   getPool('antojados')   → antojados_core (biz_posts, soc_posts, etc.)
 *   getPool('integration') → integración analítica (eventos, ingesta)
 *   getPool('analytics')   → datos analíticos (reportes, dashboards)
 *   getPool() default      → GT_APP (pool genérico)
 *
 * REGLAS:
 *   - Feed de AntojadosMX usa getPool('antojados') exclusivamente.
 *   - Eventos analíticos (likes, views) usan getPool('integration').
 * ══════════════════════════════════════════════════════════════════════════════
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const sql = require('mssql');

function poolConfig(server, port, database, user, password, trustCert) {
  return {
    server,
    port: parseInt(port, 10),
    database,
    user,
    password,
        options: {
      encrypt: process.env.GT_APP_ENCRYPT === 'true',
      trustServerCertificate: trustCert === 'true' || trustCert === true,
      enableQuotedIdentifier: true,
    },
    pool: { max: 10, min: 0, idleTimeoutMillis: 30000 },
  };
}

let poolApp, poolAnalytics, poolIntegration, poolAntojados;

async function connectAll() {
  poolApp = await new sql.ConnectionPool(
    poolConfig(
      process.env.GT_APP_SERVER,
      process.env.GT_APP_PORT || 1433,
      process.env.GT_APP_NAME,
      process.env.GT_APP_USER,
      process.env.GT_APP_PASS,
      process.env.GT_APP_TRUST_CERT
    )
  ).connect();

  poolAnalytics = await new sql.ConnectionPool(
    poolConfig(
      process.env.GT_ANALYTICS_SERVER,
      process.env.GT_ANALYTICS_PORT || 1433,
      process.env.GT_ANALYTICS_NAME,
      process.env.GT_ANALYTICS_USER,
      process.env.GT_ANALYTICS_PASS,
      process.env.GT_ANALYTICS_TRUST_CERT
    )
  ).connect();

  poolIntegration = await new sql.ConnectionPool(
    poolConfig(
      process.env.GT_INTEGRATION_SERVER,
      process.env.GT_INTEGRATION_PORT || 1433,
      process.env.GT_INTEGRATION_NAME,
      process.env.GT_INTEGRATION_USER,
      process.env.GT_INTEGRATION_PASS,
      process.env.GT_INTEGRATION_TRUST_CERT
    )
  ).connect();

  poolAntojados = await new sql.ConnectionPool(
    poolConfig(
      process.env.GT_ANTOJADOS_SERVER,
      process.env.GT_ANTOJADOS_PORT || 1433,
      process.env.GT_ANTOJADOS_NAME,
      process.env.GT_ANTOJADOS_USER,
      process.env.GT_ANTOJADOS_PASS,
      process.env.GT_ANTOJADOS_TRUST_CERT
    )
  ).connect();

  console.log('[db] Pools conectados: GT_APP, GT_ANALYTICS, GT_INTEGRATION, GT_ANTOJADOS');
}

function getPool(name) {
  if (name === 'analytics') return poolAnalytics;
  if (name === 'integration') return poolIntegration;
  if (name === 'antojados') return poolAntojados;
  return poolApp;
}

module.exports = { connectAll, getPool, sql };
