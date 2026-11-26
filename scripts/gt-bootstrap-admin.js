'use strict';

const readline = require('node:readline');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { randomUUID } = require('node:crypto');
const sql = require('mssql');
const { hashPassword } = require('../src/services/antojados/gt-auth-credentials');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

function requireText(value, label, max) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw new Error(`${label} es obligatorio y no debe exceder ${max} caracteres.`);
  }
  return value.trim();
}

function validateInput(input) {
  const employeeNumber = requireText(input.employeeNumber, 'Número de empleado', 64);
  const displayName = requireText(input.displayName, 'Nombre del empleado', 200);
  const username = requireText(input.username, 'Usuario GT', 160);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.hiredOn || '')) throw new Error('La fecha debe tener formato AAAA-MM-DD.');
  const date = new Date(`${input.hiredOn}T00:00:00Z`);
  if (Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== input.hiredOn) {
    throw new Error('La fecha de ingreso no es válida.');
  }
  return { employeeNumber, displayName, username, hiredOn: input.hiredOn };
}

function validateAreas(areas) {
  if (!Array.isArray(areas) || areas.length === 0 || areas.length > 1000) throw new Error('El snapshot de áreas está vacío o es inválido.');
  const ids = new Set();
  const codes = new Set();
  const limits = { IK: 120, PC: 120, DIM_CODE: 200, LABEL: 300 };
  for (const area of areas) {
    if (!area || typeof area !== 'object') throw new Error('Área inválida en el snapshot.');
    for (const [field, max] of Object.entries(limits)) {
      if (typeof area[field] !== 'string' || !area[field].trim() || area[field] !== area[field].trim() || area[field].length > max) {
        throw new Error(`${field} inválido en el snapshot.`);
      }
    }
    if (!/^[a-z0-9]+(?:_[a-z0-9]+)+$/.test(area.DIM_CODE)) throw new Error('DIM_CODE inválido en el snapshot.');
    if (ids.has(area.IK) || codes.has(area.DIM_CODE)) throw new Error('El snapshot contiene áreas duplicadas.');
    ids.add(area.IK);
    codes.add(area.DIM_CODE);
  }
  for (const code of ['configuracion_seguridad_locaciones', 'configuracion_seguridad_accesos', 'configuracion_seguridad_seguridad']) {
    if (!codes.has(code)) throw new Error(`Falta ${code} en el snapshot.`);
  }
  return areas.map(({ IK, PC, DIM_CODE, LABEL }) => ({ IK, PC, DIM_CODE, LABEL }));
}

async function bootstrap(pool, input, passwordHash, areas, sqlTypes = sql) {
  const data = validateInput(input);
  const approvedAreas = validateAreas(areas);
  if (typeof passwordHash !== 'string' || !/^scrypt\$32768\$8\$1\$[a-f0-9]{32}\$[a-f0-9]{64}$/.test(passwordHash)) {
    throw new Error('Hash de contraseña GT inválido.');
  }
  const result = await pool.request()
    .input('employeeId', sqlTypes.NVarChar(64), randomUUID())
    .input('userId', sqlTypes.NVarChar(64), randomUUID())
    .input('roleId', sqlTypes.NVarChar(120), randomUUID())
    .input('accessId', sqlTypes.NVarChar(120), randomUUID())
    .input('employeeNumber', sqlTypes.NVarChar(64), data.employeeNumber)
    .input('displayName', sqlTypes.NVarChar(200), data.displayName)
    .input('username', sqlTypes.NVarChar(160), data.username)
    .input('hiredOn', sqlTypes.Date, data.hiredOn)
    .input('passwordHash', sqlTypes.NVarChar(512), passwordHash)
    .input('areasJson', sqlTypes.NVarChar(sqlTypes.MAX), JSON.stringify(approvedAreas))
    .query(`
      SET XACT_ABORT ON;
      BEGIN TRY
        BEGIN TRANSACTION;
        DECLARE @lock int;
        EXEC @lock = sp_getapplock @Resource = N'GT_BOOTSTRAP_ADMIN',
          @LockMode = N'Exclusive', @LockOwner = N'Transaction', @LockTimeout = 10000;
        IF @lock < 0 THROW 51600, N'No fue posible obtener el bloqueo de arranque GT.', 1;
        IF DB_NAME() <> N'ATLX_ANTOJADOS_APP'
          THROW 51601, N'Base de datos incorrecta para el arranque GT.', 1;
        IF EXISTS (SELECT 1 FROM GT_configuracion_seguridad.sec_users WITH (TABLOCKX, HOLDLOCK))
          THROW 51602, N'Ya existen usuarios GT; no se puede ejecutar el primer arranque.', 1;
        IF EXISTS (SELECT 1 FROM GT_configuracion_seguridad.sec_roles WITH (UPDLOCK, HOLDLOCK) WHERE Code = N'ADMIN_GENERAL')
          THROW 51603, N'Ya existe el perfil ADMIN_GENERAL; requiere revisión.', 1;
        DECLARE @instance nvarchar(64);
        SELECT @instance = location_instancia_id
        FROM GT_configuracion_seguridad.loc_instancias WITH (UPDLOCK, HOLDLOCK)
        WHERE instance_code = N'MATRIZ' AND is_active = 1
          AND tenant_id = N'8c413b24-02ba-4873-bc8b-25ed700ef7cf';
        IF @instance IS NULL THROW 51604, N'No se encontró la instancia Matriz activa de GT.', 1;
        IF EXISTS (SELECT 1 FROM GT_configuracion_seguridad.loc_area_template WITH (TABLOCKX, HOLDLOCK)
                   WHERE location_instancia_id = @instance)
          THROW 51606, N'La plantilla de Matriz ya contiene áreas; se requiere revisión antes del arranque.', 1;
        IF EXISTS (SELECT 1 FROM gt_antojadosmx_administracion_nomina.adm_employees WITH (UPDLOCK, HOLDLOCK)
                   WHERE instance_id = @instance AND employee_number = @employeeNumber)
          THROW 51605, N'El número de empleado ya existe en Matriz.', 1;
        DECLARE @now datetime2(7) = SYSUTCDATETIME();
        INSERT GT_configuracion_seguridad.loc_area_template
          (area_location_id, location_instancia_id, ik, pc, dim_code, label, is_active, created_at, updated_at)
        SELECT CONVERT(nvarchar(36), NEWID()), @instance, ik, pc, dim_code, label, 1, @now, @now
        FROM OPENJSON(@areasJson) WITH (
          ik nvarchar(120) '$.IK', pc nvarchar(120) '$.PC',
          dim_code nvarchar(200) '$.DIM_CODE', label nvarchar(300) '$.LABEL'
        );
        IF @@ROWCOUNT <> (SELECT COUNT(*) FROM OPENJSON(@areasJson))
          THROW 51607, N'No se guardó completo el snapshot aprobado.', 1;
        INSERT gt_antojadosmx_administracion_nomina.adm_employees
          (employee_id, instance_id, employee_number, display_name, employment_status, hired_on, created_at, updated_at)
        VALUES (@employeeId, @instance, @employeeNumber, @displayName, N'active', @hiredOn, @now, @now);
        INSERT GT_configuracion_seguridad.sec_users
          (UserId, EmployeeId, InstanceId, UserName, DisplayName, PasswordHash, PasswordAlgo, IsActive, CreatedAt, UpdatedAt)
        VALUES (@userId, @employeeId, @instance, @username, @displayName, @passwordHash, N'scrypt', 1, @now, @now);
        INSERT GT_configuracion_seguridad.sec_roles (RoleId, Code, Name, IsActive, CreatedAt, UpdatedAt)
        VALUES (@roleId, N'ADMIN_GENERAL', N'Administrador general', 1, @now, @now);
        INSERT GT_configuracion_seguridad.sec_role_permissions (role_id, action_code, is_active, created_at, updated_at)
        SELECT @roleId, action_code, 1, @now, @now
        FROM (VALUES (N'PERMISO.CONSULTAR'), (N'PERMISO.EDITAR'), (N'PERMISO.APROBAR'),
                     (N'PERMISO.AUTORIZAR'), (N'PERMISO.EJECUTAR')) AS actions(action_code);
        INSERT GT_configuracion_seguridad.sec_user_profile_access
          (user_profile_access_id, access_id, employee_id, user_id, profile_id, access_label, access_mode,
           grants_all_access, is_active, created_at, updated_at, created_by, updated_by)
        VALUES (@accessId, @instance, @employeeId, @userId, @roleId, N'Matriz', N'checked',
                0, 1, @now, @now, @userId, @userId);
        INSERT GT_configuracion_seguridad.sec_user_area_checked
          (user_profile_access_id, location_instancia_id, area_location_id, is_active, created_at, updated_at)
        SELECT @accessId, @instance, area_location_id, 1, @now, @now
        FROM GT_configuracion_seguridad.loc_area_template WITH (HOLDLOCK)
        WHERE location_instancia_id = @instance AND is_active = 1;
        DECLARE @areaCount int = @@ROWCOUNT;
        IF @areaCount <> (SELECT COUNT(*) FROM OPENJSON(@areasJson))
          THROW 51608, N'No se asignaron todas las áreas aprobadas.', 1;
        COMMIT TRANSACTION;
        SELECT @areaCount AS areaCount;
      END TRY
      BEGIN CATCH
        IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
        THROW;
      END CATCH;
    `);
  return result.recordset[0].areaCount;
}

function ask(rl, prompt) {
  return new Promise(resolve => rl.question(prompt, resolve));
}

function readSecret(prompt) {
  return new Promise((resolve, reject) => {
    process.stdout.write(prompt);
    readline.emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    let value = '';
    function done(error) {
      process.stdin.removeListener('keypress', onKey);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdout.write('\n');
      if (error) reject(error);
      else resolve(value);
    }
    function onKey(text, key) {
      if (key?.ctrl && key.name === 'c') return done(new Error('Operación cancelada.'));
      if (key?.name === 'return' || key?.name === 'enter') return done();
      if (key?.name === 'backspace') { value = Array.from(value).slice(0, -1).join(''); return; }
      if (text && !key?.ctrl && !key?.meta && !key?.sequence?.startsWith('\u001b')) value += text;
    }
    process.stdin.on('keypress', onKey);
    process.stdin.resume();
  });
}

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Se requiere una terminal interactiva.');
  for (const name of ['GT_ANTOJADOS_SERVER', 'GT_ANTOJADOS_NAME', 'GT_ANTOJADOS_USER', 'GT_ANTOJADOS_PASS']) {
    if (!process.env[name]) throw new Error(`Falta configurar ${name} en el entorno de la API.`);
  }
  if (process.env.GT_ANTOJADOS_NAME !== 'ATLX_ANTOJADOS_APP') throw new Error('La base configurada no es ATLX_ANTOJADOS_APP.');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  let input;
  try {
    console.log('Primer administrador GT de Matriz.');
    input = validateInput({
      employeeNumber: await ask(rl, 'Número de empleado: '),
      displayName: await ask(rl, 'Nombre del empleado: '),
      hiredOn: await ask(rl, 'Fecha de ingreso (AAAA-MM-DD): '),
      username: await ask(rl, 'Usuario GT: '),
    });
  } finally {
    rl.close();
  }
  const scannerPath = path.resolve(__dirname, '../../../Atlx_GT_AntojadosMx/src/domain/gtAreaScanner.js');
  const { scanDrawerAreas } = await import(pathToFileURL(scannerPath).href);
  const areas = validateAreas(scanDrawerAreas());
  console.log('\nSnapshot inicial para Matriz:');
  for (const area of areas) console.log(`  ${area.LABEL} (${area.DIM_CODE})`);
  const approval = readline.createInterface({ input: process.stdin, output: process.stdout });
  let answer;
  try {
    answer = await ask(approval, '\nEscribe APROBAR para guardar estas áreas y crear el administrador: ');
  } finally {
    approval.close();
  }
  if (answer !== 'APROBAR') throw new Error('Snapshot no aprobado; no se modificó SQL.');
  const password = await readSecret('Contraseña GT (mínimo 12 caracteres, no se muestra): ');
  const confirmation = await readSecret('Confirmar contraseña: ');
  if (password !== confirmation) throw new Error('Las contraseñas no coinciden.');
  const passwordHash = await hashPassword(password);
  const pool = new sql.ConnectionPool({
    server: process.env.GT_ANTOJADOS_SERVER,
    port: Number(process.env.GT_ANTOJADOS_PORT || 1433),
    database: process.env.GT_ANTOJADOS_NAME,
    user: process.env.GT_ANTOJADOS_USER,
    password: process.env.GT_ANTOJADOS_PASS,
    options: {
      encrypt: process.env.GT_APP_ENCRYPT === 'true',
      trustServerCertificate: process.env.GT_ANTOJADOS_TRUST_CERT === 'true',
      enableQuotedIdentifier: true,
    },
  });
  try {
    await pool.connect();
    const count = await bootstrap(pool, input, passwordHash, areas);
    console.log(`Administrador creado en Matriz. Áreas aprobadas y asignadas: ${count}.`);
  } finally {
    await pool.close();
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(`No se creó el administrador: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { bootstrap, validateInput, validateAreas };
