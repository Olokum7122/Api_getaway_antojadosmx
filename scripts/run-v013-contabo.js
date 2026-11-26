// Runner V013 (contabo)
require('dotenv').config({ path: '/opt/api_antojados/scripts/contabo-linux/.env' });
const fs = require('fs');
const sql = require('/opt/api_antojados/node_modules/mssql');

async function main() {
  const pool = await sql.connect({
    server: process.env.SQL_HOST,
    port: parseInt(process.env.SQL_PORT || '1433', 10),
    database: 'ATLX_ANTOJADOS_APP',
    user: process.env.SQL_USER,
    password: process.env.SQL_PASSWORD,
    options: { encrypt: false, trustServerCertificate: true },
  });
  const txt = fs.readFileSync('/tmp/V013.sql', 'utf8');
  await pool.request().batch(txt);
  console.log('V013 APLICADO OK');
  await pool.close();
}
main().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });