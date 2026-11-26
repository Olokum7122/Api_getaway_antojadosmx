'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mapDetails } = require('./postHipercamposFeed');

test('proyecta campos nuevos sin perder repeticiones ni valores falsos', () => {
  const mapped = mapDetails(JSON.stringify([
    { codigo: 'titulo', etiqueta: 'Título', tipo: 'texto', valor_texto: 'Uno' },
    { codigo: 'titulo', etiqueta: 'Otro', tipo: 'texto', valor_texto: 'Dos' },
    { codigo: 'visible', etiqueta: 'Visible', tipo: 'booleano', valor_booleano: false },
    { codigo: 'fecha', etiqueta: 'Fecha', tipo: 'fecha', valor_fecha: '2026-11-24T00:00:00' },
  ]));
  assert.deepEqual(JSON.parse(mapped.campos_json), { titulo: 'Uno', visible: false, fecha: '2026-11-24' });
  assert.equal(mapped.campos_detalle.length, 4);
  assert.equal(mapped.campos_detalle[1].valor, 'Dos');
});

test('no oculta una respuesta de detalle inválida', () => {
  assert.throws(() => mapDetails('no-json'), /JSON inválido/);
  assert.throws(() => mapDetails('[{"codigo":"x","etiqueta":"X","tipo":"desconocido"}]'), /campo publicado/);
});

test('proyecta porcentajes publicados como valores numéricos', () => {
  const mapped = mapDetails(JSON.stringify([{ codigo: 'descuento', etiqueta: 'Descuento', tipo: 'porcentaje', valor_decimal: 0 }]));
  assert.equal(JSON.parse(mapped.campos_json).descuento, 0);
  assert.equal(mapped.campos_detalle[0].valor, 0);
});
