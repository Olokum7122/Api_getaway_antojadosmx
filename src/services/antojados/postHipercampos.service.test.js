'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createService } = require('./postHipercampos.service');

const field = { codigo: 'titulo', nombre: 'Título', tipo: 'texto', min: 0, max: 1,
  campo_id_uso: 'a4d94c3e-0b70-43cb-ae0c-236d0d779c43',
  campo_id_version: 'a4d94c3e-0b70-43cb-ae0c-236d0d779c44' };
const format = { id: 'a4d94c3e-0b70-43cb-ae0c-236d0d779c42', version: 1 };
const body = () => ({ revision: 0, version: 1, instancias: [{ codigo: 'titulo', label: 'Título', valor: null }] });

test('autoriza el post y valida el borrador antes de guardar sus referencias de catálogo', async () => {
  const calls = [];
  const service = createService({
    run: async (name, args) => {
      calls.push({ name, args });
      return name.endsWith('_get') ? { recordsets: [[{ biz_post_id: 'p', campos_legacy_json: '{"titulo":"Antiguo"}' }], []] }
        : { recordset: [{ revision: 1 }] };
    },
    engine: {
      consultarVersion: async () => ({ formato: format, campos: [field] }),
      validarInstancias: async (_version, _rows, _request, _format, options) => {
        assert.deepEqual(options, { borrador: true });
        return { valido: true, errores: [] };
      },
    },
  });
  assert.deepEqual(await service.save('actor', 'p', body()), { revision: 1 });
  assert.deepEqual(calls.map(call => call.name), ['usp_post_hc_admin_get', 'usp_post_hc_admin_guardar']);
  const json = calls[1].args.find(arg => arg[0] === 'instancias_json')[2];
  assert.deepEqual(JSON.parse(json), [{ codigo: 'titulo', etiqueta: 'Título', tipo: 'texto',
    campo_id_uso: field.campo_id_uso, campo_id_version: field.campo_id_version, valor_texto: null }]);
});

test('no guarda si el post no está autorizado o la validación del motor falla', async () => {
  let writes = 0;
  const denied = createService({ run: async () => { throw Object.assign(new Error('No autorizado'), { status: 403 }); } });
  await assert.rejects(denied.save('actor', 'p', body()), { status: 403 });
  const invalid = createService({
    run: async name => {
      if (name.endsWith('_guardar')) writes++;
      return { recordsets: [[{ biz_post_id: 'p' }], []] };
    },
    engine: { consultarVersion: async () => ({ formato: format, campos: [field] }),
      validarInstancias: async () => ({ valido: false, errores: ['Valor inválido'] }) },
  });

  await assert.rejects(invalid.save('actor', 'p', body()), { status: 400 });
  assert.equal(writes, 0);
});

test('guarda y publica un porcentaje usando la columna decimal', async () => {
  const percent = { ...field, codigo: 'descuento', nombre: 'Descuento', tipo: 'porcentaje' };
  let saved;
  const service = createService({
    run: async (name, args) => {
      if (name.endsWith('_get')) return { recordsets: [[{ revision: 1, hc_borrador_version: 1, hc_borrador_formato_id: format.id }],
        [{ codigo: 'descuento', etiqueta: 'Descuento', tipo: 'porcentaje', campo_id_uso: percent.campo_id_uso,
          campo_id_version: percent.campo_id_version, valor_decimal: 12.5 }]] };
      if (name.endsWith('_guardar')) saved = JSON.parse(args.find(arg => arg[0] === 'instancias_json')[2]);
      return { recordset: [{ revision: 2 }] };
    },
    engine: {
      consultarVersion: async () => ({ formato: format, campos: [percent] }),
      validarInstancias: async (_version, instances) => {
        assert.deepEqual(instances, [{ codigo: 'descuento', label: 'Descuento', valor: 12.5 }]);
        return { valido: true, errores: [] };
      },
    },
  });
  const instancias = [{ codigo: 'descuento', label: 'Descuento', valor: 12.5 }];
  await service.save('actor', 'p', { revision: 1, version: 1, instancias });
  assert.equal(saved[0].valor_decimal, 12.5);
  assert.equal(saved[0].tipo, 'porcentaje');
  await service.publish('actor', 'p', 1);
});

test('guarda el badge de sponsor mediante el catálogo compartido sin alterar su clasificación', async () => {
  const previous = process.env.AMX_SPONSOR_BADGE_CATALOG_ENABLED;
  process.env.AMX_SPONSOR_BADGE_CATALOG_ENABLED = 'true';
  const calls = [];
  const badge = { ...field, codigo: 'badge' };
  const service = createService({
    run: async (name, args) => {
      calls.push({ name, args });
      if (name.endsWith('_get')) return { recordsets: [[{ biz_post_id: 'p' }], []] };
      return { recordset: [{ revision: 1 }] };
    },
    engine: {
      consultarVersion: async () => ({ formato: format, campos: [badge] }),
      validarInstancias: async (_version, rows) => {
        assert.equal(rows[0].valor, 'Especial');
        return { valido: true, errores: [] };
      },
    },
  });
  try {
    await service.save('actor', 'p', { revision: 0, version: 1,
      instancias: [{ codigo: 'badge', label: 'Badge', valor: '  Especial  ' }] });
    assert.equal(calls[1].name, 'usp_post_hc_admin_guardar_badges');
    const rows = JSON.parse(calls[1].args.find(arg => arg[0] === 'instancias_json')[2]);
    assert.equal(rows[0].valor_texto, 'Especial');
    assert.equal(calls[1].args.some(arg => arg[0] === 'portafolio_id' || arg[0] === 'badge_id'), false);
  } finally {
    if (previous === undefined) delete process.env.AMX_SPONSOR_BADGE_CATALOG_ENABLED;
    else process.env.AMX_SPONSOR_BADGE_CATALOG_ENABLED = previous;
  }
});

test('consulta badges del post con el actor autenticado', async () => {
  const service = createService({ run: async (name, args) => {
    assert.equal(name, 'usp_sponsor_badges_editor');
    assert.deepEqual(args.map(arg => [arg[0], arg[2]]), [['actor_user_id', 'actor'], ['post_id', 'p']]);
    return { recordset: [{ badge: 'PROMO' }, { badge: 'NUEVO' }] };
  } });
  assert.deepEqual(await service.badges('actor', 'p'), { badges: ['PROMO', 'NUEVO'] });
});

test('publica solo tras validar el borrador y la versión persistida', async () => {
  const calls = [];
  const service = createService({
    run: async name => {
      calls.push(name);
      if (name.endsWith('_get')) return { recordsets: [[{ revision: 3, hc_borrador_version: 1, hc_borrador_formato_id: format.id }],
        [{ codigo: field.codigo, etiqueta: 'Título', tipo: 'texto', campo_id_uso: field.campo_id_uso,
          campo_id_version: field.campo_id_version, valor_texto: 'Nuevo' }]] };
      return { recordset: [{ revision: 4 }] };
    },
    engine: {
      consultarVersion: async () => ({ formato: format, campos: [field] }),
      validarInstancias: async (_version, instances) => {
        assert.deepEqual(instances, [{ codigo: 'titulo', label: 'Título', valor: 'Nuevo' }]);
        return { valido: true, errores: [] };
      },
    },
  });
  await assert.rejects(service.publish('actor', 'p', 2), { status: 409 });
  assert.deepEqual(await service.publish('actor', 'p', 3), { revision: 4 });
  assert.deepEqual(calls, ['usp_post_hc_admin_get', 'usp_post_hc_admin_get', 'usp_post_hc_admin_publicar']);
});
