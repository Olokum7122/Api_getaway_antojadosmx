'use strict';

const BASE_PATH = '/v1/clientes/antojadosmx/objetos/post/formatos';
const CODE = /^[a-z][a-z0-9_]{0,79}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TYPES = new Set(['texto', 'texto_largo', 'fecha', 'fecha_hora', 'decimal', 'moneda', 'porcentaje', 'entero', 'booleano', 'accion', 'logo_sponsor']);
const FORMATOS = new Set(['post_sponsor', 'post_social_social', 'post_social_resena', 'post_social_shorts']);

function serviceError(message) {
  return Object.assign(new Error(message), { status: 502 });
}

async function request(path, body) {
  const key = process.env.GT_GATEWAY_KEY;
  if (!key) throw Object.assign(new Error('El Hipercatálogo no está configurado.'), { status: 503 });
  let base;
  try { base = new URL(process.env.HIPERCATALOGO_API_URL || 'http://127.0.0.1:4418'); }
  catch { throw Object.assign(new Error('La dirección del Hipercatálogo es inválida.'), { status: 503 }); }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname);
  if ((base.protocol !== 'https:' && !(base.protocol === 'http:' && local)) ||
      base.username || base.password || base.pathname !== '/' || base.search || base.hash) {
    throw Object.assign(new Error('La conexión al Hipercatálogo no es segura.'), { status: 503 });
  }
  let response;
  try {
    response = await fetch(new URL(path, base), {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'x-atlx-gateway-key': key, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    console.error('[hipercatalogo] Error de conexión:', error.name);
    throw serviceError('No se pudo conectar al Hipercatálogo.');
  }
  if (!response.ok) throw serviceError('El Hipercatálogo no pudo procesar la consulta.');
  try { return await response.json(); }
  catch { throw serviceError('El Hipercatálogo devolvió una respuesta inválida.'); }
}

function validarFormato(formato) {
  if (!FORMATOS.has(formato)) throw Object.assign(new Error('Formato de Hipercatálogo no disponible.'), { status: 400 });
}

async function consultarVersion(formato, version, consultar = request) {
  validarFormato(formato);
  if (!Number.isInteger(version) || version < 1 || version > 2147483647) {
    throw Object.assign(new Error('La versión del Hipercatálogo es inválida.'), { status: 400 });
  }
  const result = await consultar(`${BASE_PATH}/${formato}/versiones/${version}/campos`);
  if (!result?.formato || result.formato.formato_codigo !== formato ||
      result.formato.formato_numero_version !== version || typeof result.formato.formato_id_version !== 'string' ||
      !UUID.test(result.formato.formato_id_version) || !Array.isArray(result.campos) || !result.campos.length) {
    throw serviceError('El formato publicado es inválido.');
  }
  const campos = result.campos.map(item => {
    if (!item || typeof item.campo_codigo_uso !== 'string' || !CODE.test(item.campo_codigo_uso) || typeof item.campo_etiqueta_defecto !== 'string' ||
        !item.campo_etiqueta_defecto.trim() || !TYPES.has(item.tipo_dato_codigo) ||
        typeof item.campo_id_uso !== 'string' || !UUID.test(item.campo_id_uso) ||
        typeof item.campo_id_version !== 'string' || !UUID.test(item.campo_id_version) ||
        item.formato_id_version !== result.formato.formato_id_version ||
        !Number.isInteger(item.campo_cantidad_minima) || item.campo_cantidad_minima < 0 || item.campo_cantidad_minima > 2147483647 ||
        (item.campo_cantidad_maxima !== null && (!Number.isInteger(item.campo_cantidad_maxima) ||
          item.campo_cantidad_maxima < 1 || item.campo_cantidad_maxima > 2147483647 ||
          item.campo_cantidad_minima > item.campo_cantidad_maxima))) {
      throw serviceError('La definición de un campo publicado es inválida.');
    }
    if (item.control_codigo === 'imagen_sponsor' && item.tipo_dato_codigo !== 'texto') {
      throw serviceError('El control de imagen requiere un dato de texto.');
    }
    let propiedades;
    if (item.control_codigo === 'telefono') {
      try { propiedades = JSON.parse(item.campo_propiedades_version); }
      catch { throw serviceError('Las propiedades telefónicas del catálogo son inválidas.'); }
      if (item.tipo_dato_codigo !== 'texto' || !propiedades || typeof propiedades !== 'object' ||
          Array.isArray(propiedades) || propiedades.representacion !== 'action_button' ||
          propiedades.validacion !== 'telefono_internacional' ||
          typeof propiedades.accion !== 'string' || !/^[A-Z][A-Z0-9_]{0,79}$/.test(propiedades.accion) ||
          typeof propiedades.label !== 'string' || !propiedades.label.trim() || propiedades.label.length > 160 ||
          typeof propiedades.icono !== 'string' || !CODE.test(propiedades.icono) ||
          Object.keys(propiedades).some(key => !['representacion', 'accion', 'validacion', 'label', 'icono'].includes(key))) {
        throw serviceError('La definición telefónica del catálogo es inválida.');
      }
    }
    return {
      codigo: item.campo_codigo_uso, nombre: item.campo_etiqueta_defecto,
      tipo: item.control_codigo === 'imagen_sponsor' ? 'logo_sponsor' : item.tipo_dato_codigo,
      ...(propiedades ? { control: 'telefono', propiedades } : {}),
      min: item.campo_cantidad_minima, max: item.campo_cantidad_maxima,
      campo_id_uso: item.campo_id_uso, campo_id_version: item.campo_id_version,
    };
  });
  if (new Set(campos.map(item => item.codigo)).size !== campos.length) throw serviceError('El formato tiene campos duplicados.');
  if (campos.filter(item => item.tipo === 'logo_sponsor').some(item => formato !== 'post_sponsor' || item.min !== 0 || item.max !== 1) ||
      campos.filter(item => item.tipo === 'logo_sponsor').length > 1) {
    throw serviceError('El campo de logo compartido es inválido.');
  }
  return { formato: { id: result.formato.formato_id_version, version }, campos };
}

async function consultarPublicado(consultar = request, formato = 'post_sponsor') {
  validarFormato(formato);
  const listing = await consultar(BASE_PATH);
  if (!Array.isArray(listing?.formatos)) throw serviceError('La lista de formatos es inválida.');
  const versiones = listing.formatos.filter(item => item.formato_codigo === formato);
  if (!versiones.length) return { formato: null, campos: [] };
  if (versiones.some(item => !Number.isInteger(item.formato_numero_version) || item.formato_numero_version < 1 || item.formato_numero_version > 2147483647)) {
    throw serviceError('La versión del formato es inválida.');
  }
  return consultarVersion(formato, Math.max(...versiones.map(item => item.formato_numero_version)), consultar);
}

async function validarInstancias(version, instancias, consultar = request, formato = 'post_sponsor', { borrador = false } = {}) {
  validarFormato(formato);
  if (!Number.isInteger(version) || version < 1 || version > 2147483647 || !Array.isArray(instancias)) {
    throw Object.assign(new Error('La versión y las instancias del Hipercatálogo son obligatorias.'), { status: 400 });
  }
  const result = await consultar('/v1/validaciones/instancias', {
    cliente: 'antojadosmx', objeto: 'post', formato, version, instancias, ...(borrador ? { borrador: true } : {}),
  });
  if (!result || typeof result.valido !== 'boolean' || !Array.isArray(result.errores) ||
      result.errores.some(error => typeof error !== 'string') ||
      result.valido !== (result.errores.length === 0)) {
    throw serviceError('La validación del Hipercatálogo es inválida.');
  }
  return result;
}

module.exports = { consultarPublicado, consultarVersion, validarInstancias };
