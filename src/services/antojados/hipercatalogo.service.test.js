'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { consultarPublicado, consultarVersion, validarInstancias } = require('./hipercatalogo.service');
const version = 'a4d94c3e-0b70-43cb-ae0c-236d0d779c42';
const uso = 'a4d94c3e-0b70-43cb-ae0c-236d0d779c43';
const campo = 'a4d94c3e-0b70-43cb-ae0c-236d0d779c44';

test('elige la versión publicada más reciente y devuelve referencias de sus campos', async () => {
  const calls = [];
  const result = await consultarPublicado(async path => {
    calls.push(path);
    if (calls.length === 1) return { formatos: [
      { formato_codigo: 'post_sponsor', formato_numero_version: 2 },
      { formato_codigo: 'otro', formato_numero_version: 9 },
      { formato_codigo: 'post_sponsor', formato_numero_version: 4 },
    ] };
    return {
      formato: { formato_codigo: 'post_sponsor', formato_numero_version: 4, formato_id_version: version },
      campos: [{ formato_id_version: version, campo_id_uso: uso, campo_id_version: campo,
        campo_codigo_uso: 'titulo', campo_etiqueta_defecto: 'Título', tipo_dato_codigo: 'texto',
        campo_cantidad_minima: 0, campo_cantidad_maxima: 1 }],
    };
  });

  assert.match(calls[1], /post_sponsor\/versiones\/4\/campos$/);
  assert.deepEqual(result, { formato: { id: version, version: 4 }, campos: [
    { codigo: 'titulo', nombre: 'Título', tipo: 'texto', min: 0, max: 1, campo_id_uso: uso, campo_id_version: campo },
  ] });
});

test('conserva el tipo porcentaje de una definición publicada', async () => {
  const result = await consultarVersion('post_sponsor', 4, async () => ({
    formato: { formato_codigo: 'post_sponsor', formato_numero_version: 4, formato_id_version: version },
    campos: [{ formato_id_version: version, campo_id_uso: uso, campo_id_version: campo,
      campo_codigo_uso: 'descuento', campo_etiqueta_defecto: 'Descuento', tipo_dato_codigo: 'porcentaje',
      campo_cantidad_minima: 0, campo_cantidad_maxima: 1 }],
  }));
  assert.equal(result.campos[0].tipo, 'porcentaje');
});

test('reconoce el selector de imagen del sponsor almacenado como texto', async () => {
  const row = { formato_id_version: version, campo_id_uso: uso, campo_id_version: campo,
    campo_codigo_uso: 'logo', campo_etiqueta_defecto: 'Logo', tipo_dato_codigo: 'texto',
    control_codigo: 'imagen_sponsor', campo_cantidad_minima: 0, campo_cantidad_maxima: 1 };
  const response = { formato: { formato_codigo: 'post_sponsor', formato_numero_version: 4, formato_id_version: version }, campos: [row] };
  const result = await consultarVersion('post_sponsor', 4, async () => response);
  assert.equal(result.campos[0].tipo, 'logo_sponsor');
  await assert.rejects(consultarVersion('post_sponsor', 4, async () => ({
    ...response, campos: [{ ...row, tipo_dato_codigo: 'fecha' }],
  })), /requiere un dato de texto/);
});

test('conserva las propiedades versionadas del control telefónico', async () => {
  const propiedades = { representacion: 'action_button', accion: 'OPEN_WHATSAPP',
    validacion: 'telefono_internacional', label: 'WhatsApp', icono: 'whatsapp' };
  const row = { formato_id_version: version, campo_id_uso: uso, campo_id_version: campo,
    campo_codigo_uso: 'whatsapp', campo_etiqueta_defecto: 'WhatsApp Business', tipo_dato_codigo: 'texto',
    control_codigo: 'telefono', campo_propiedades_version: JSON.stringify(propiedades),
    campo_cantidad_minima: 0, campo_cantidad_maxima: 1 };
  const response = { formato: { formato_codigo: 'post_sponsor', formato_numero_version: 4, formato_id_version: version }, campos: [row] };
  const result = await consultarVersion('post_sponsor', 4, async () => response);
  assert.equal(result.campos[0].control, 'telefono');
  assert.deepEqual(result.campos[0].propiedades, propiedades);
  await assert.rejects(consultarVersion('post_sponsor', 4, async () => ({
    ...response, campos: [{ ...row, campo_propiedades_version: 'null' }],
  })), /inválida/);
});

test('distingue la ausencia de publicación de una respuesta inválida', async () => {
  assert.deepEqual(await consultarPublicado(async () => ({ formatos: [] })), { formato: null, campos: [] });
  await assert.rejects(consultarPublicado(async () => ({ formatos: 'inválido' })), /inválida/);
  let calls = 0;
  await assert.rejects(consultarPublicado(async () => ++calls === 1
    ? { formatos: [{ formato_codigo: 'post_sponsor', formato_numero_version: 1 }] }
    : { formato: { formato_codigo: 'post_sponsor', formato_numero_version: 1, formato_id_version: version }, campos: [{}] }), /campo publicado/);
});

test('valida instancias con la versión publicada indicada sin enviar secretos al cliente', async () => {
  const instancias = [{ codigo: 'titulo', label: 'Título', valor: 'Mi post' }];
  const result = await validarInstancias(4, instancias, async (path, body) => {
    assert.equal(path, '/v1/validaciones/instancias');
    assert.deepEqual(body, { cliente: 'antojadosmx', objeto: 'post', formato: 'post_sponsor', version: 4, instancias });
    return { valido: true, errores: [] };
  });
  assert.deepEqual(result, { valido: true, errores: [] });
  assert.deepEqual(await validarInstancias(4, instancias, async () =>
    ({ valido: false, errores: ['Valor inválido'] })), { valido: false, errores: ['Valor inválido'] });
});

test('rechaza versiones inválidas y respuestas inconsistentes de validación', async () => {
  await assert.rejects(validarInstancias(0, [], async () => { throw new Error('No debe llamarse'); }), { status: 400 });
  await assert.rejects(validarInstancias(1, [], async () => ({ valido: true, errores: ['Error'] })), { status: 502 });
});

test('consulta un formato social por su versión sin aceptar formatos ajenos', async () => {
  const result = await consultarVersion('post_social_shorts', 2, async path => {
    assert.match(path, /post_social_shorts\/versiones\/2\/campos$/);
    return {
      formato: { formato_codigo: 'post_social_shorts', formato_numero_version: 2, formato_id_version: version },
      campos: [{ formato_id_version: version, campo_id_uso: uso, campo_id_version: campo,
        campo_codigo_uso: 'titulo', campo_etiqueta_defecto: 'Título', tipo_dato_codigo: 'texto',
        campo_cantidad_minima: 1, campo_cantidad_maxima: 1 }],
    };
  });
  assert.equal(result.formato.version, 2);
  assert.equal(result.campos[0].min, 1);
  await assert.rejects(consultarVersion('otro_cliente', 2, async () => { throw new Error('No debe llamarse'); }), { status: 400 });
  assert.deepEqual(await consultarPublicado(async () => ({ formatos: [] }), 'post_social_social'), { formato: null, campos: [] });
  await validarInstancias(2, [], async (_path, body) => {
    assert.equal(body.formato, 'post_social_shorts');
    return { valido: true, errores: [] };
  }, 'post_social_shorts');
});

test('envía la validación al motor mediante POST autenticado', async t => {
  const previousKey = process.env.GT_GATEWAY_KEY;
  const previousUrl = process.env.HIPERCATALOGO_API_URL;
  const previousFetch = global.fetch;
  t.after(() => {
    if (previousKey === undefined) delete process.env.GT_GATEWAY_KEY;
    else process.env.GT_GATEWAY_KEY = previousKey;
    if (previousUrl === undefined) delete process.env.HIPERCATALOGO_API_URL;
    else process.env.HIPERCATALOGO_API_URL = previousUrl;
    global.fetch = previousFetch;
  });
  process.env.GT_GATEWAY_KEY = 'test-key';
  process.env.HIPERCATALOGO_API_URL = 'http://127.0.0.1:4418';
  global.fetch = async (url, options) => {
    assert.equal(url.href, 'http://127.0.0.1:4418/v1/validaciones/instancias');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers['x-atlx-gateway-key'], 'test-key');
    assert.equal(options.headers['content-type'], 'application/json');
    assert.equal(JSON.parse(options.body).version, 4);
    return { ok: true, json: async () => ({ valido: true, errores: [] }) };
  };
  assert.deepEqual(await validarInstancias(4, []), { valido: true, errores: [] });
});

test('solicita explícitamente la validación incompleta al guardar un borrador', async () => {
  await validarInstancias(4, [{ codigo: 'fecha', label: 'Inicio', valor: null }], async (_path, body) => {
    assert.equal(body.borrador, true);
    return { valido: true, errores: [] };
  }, 'post_sponsor', { borrador: true });
});
