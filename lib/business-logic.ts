import { Guia } from './types';

// ============================================================
// Helper de codificación segura para mailto: links.
// URLSearchParams codifica espacios como '+', pero los clientes
// de correo (mailto:) requieren '%20'. Esta función corrige eso.
// ============================================================
export function buildMailtoUrl(to: string, params: { cc?: string; subject: string; body: string }): string {
  const encode = (s: string) => encodeURIComponent(s).replace(/%20/g, '%20');
  const parts: string[] = [];
  if (params.cc) parts.push(`cc=${encode(params.cc)}`);
  parts.push(`subject=${encode(params.subject)}`);
  parts.push(`body=${encode(params.body)}`);
  return `mailto:${to}?${parts.join('&')}`;
}

// ============================================================
// Helpers de clasificación de guías
// ============================================================

export function isDevolucion(estado: string | null): boolean {
  return (estado || '').toUpperCase().trim() === 'DEVOLUCION';
}

export function isEntregada(estado: string | null): boolean {
  return (estado || '').toUpperCase().trim() === 'ENTREGADA';
}

export function isPredoc(estado: string | null): boolean {
  return (estado || '').toUpperCase().trim().startsWith('PRE-DOC');
}

// "DOCUMENTADA" es un estado normal en el Excel, pero operativamente
// significa lo mismo que pre-documentada para efectos de los indicadores:
// la guía está registrada pero aún no ha empezado su movimiento real, así
// que no debe contarse como "abierta en operación" junto con EN RUTA, EN
// ALMACEN, etc. — se excluye igual que predoc, con su propio conteo aparte.
export function isDocumentada(estado: string | null): boolean {
  return (estado || '').toUpperCase().trim() === 'DOCUMENTADA';
}

export function isCancelada(estado: string | null): boolean {
  const e = (estado || '').toUpperCase().trim();
  return e === 'CANCELADA' || e === 'CANCELADO' || e === 'CANCELADA POR CLIENTE';
}

// ============================================================
// Define qué es una "guía original" (= la base de "Guías Procesadas", la
// métrica principal de volumen). Se centraliza aquí a propósito: antes
// esta misma regla vivía duplicada, escrita a mano, en 3 archivos
// distintos (ResumenModule, CierreModal, useVigiaData) — cuando había que
// ajustarla (como agregar la exclusión de documentadas, y ahora de
// canceladas) era fácil actualizarla en unos lugares y olvidar otro,
// causando que un módulo mostrara un número y otro mostrara algo distinto
// para el mismo corte. Con una sola función, los tres siempre cuadran.
//
// Una guía es "original" si NO es, de ninguna forma: un retorno físico
// (es_retorno), un posible retorno de otro periodo, pre-documentada,
// documentada (aún no inicia movimiento real), ni cancelada.
// ============================================================
export function esGuiaOriginal(
  g: Pick<
    Guia,
    'estado_guia' | 'es_retorno' | 'es_posible_retorno_otro_periodo' | 'es_predoc' | 'es_documentada' | 'oficina_destino'
  >
): boolean {
  return (
    !esRetornoAmplio(g) &&
    !g.es_predoc &&
    !g.es_documentada &&
    !isCancelada(g.estado_guia)
  );
}

export function isEnRuta(estado: string | null): boolean {
  return (estado || '').toUpperCase().trim() === 'EN RUTA';
}

// Usado SOLO para el módulo "Resumen" (mantiene el criterio de Calificación
// cuando existe, como respaldo, porque ahí se reporta el indicador oficial)
export function isAbierta(
  g: Pick<Guia, 'estado_guia' | 'calificacion' | 'es_predoc' | 'es_documentada' | 'es_devolucion'>
): boolean {
  if (g.calificacion) return g.calificacion.toUpperCase().trim() === 'ABIERTA';
  return !g.es_predoc && !g.es_documentada && !g.es_devolucion && !isEntregada(g.estado_guia);
}

// Usado en el módulo "Guías Abiertas / En Tránsito": se basa PURAMENTE en el
// estado de la guía, ignorando Calificación. Es "abierta" cualquier guía que
// no esté entregada, devuelta, cancelada, pre-documentada o documentada.
export function isAbiertaPorEstado(
  g: Pick<Guia, 'estado_guia' | 'es_predoc' | 'es_documentada' | 'es_devolucion'>
): boolean {
  if (g.es_predoc || g.es_documentada || g.es_devolucion) return false;
  if (isEntregada(g.estado_guia)) return false;
  if (isCancelada(g.estado_guia)) return false;
  return true;
}

// Igual que isAbiertaPorEstado(), pero para la fila FÍSICA de un RETORNO
// (es_retorno=true) — para retornos, "Documentada" NO significa "aún no
// inicia su movimiento" (como sí significa para una guía original): el
// paquete de retorno ya está físicamente en poder de la empresa, solo que
// documentado por web en vez de recibido en planta. El cliente confirmó
// que "Documentada" cuenta como retorno abierto, no como excluido — ver
// también retornoEstaEntregado(), que ya solo compara contra "ENTREGADA"
// para el KPI de Retornos Abiertos.
export function esRetornoAbiertoPorEstado(g: Pick<Guia, 'estado_guia'>): boolean {
  if (isEntregada(g.estado_guia)) return false;
  if (isCancelada(g.estado_guia)) return false;
  return true;
}

// Una guía cuenta como "entrega efectiva" solo si está ENTREGADA y NO es,
// de ninguna forma, un retorno: ni explícito (es_retorno) ni un posible
// retorno de otro periodo (mismo Cliente_Paga y Nombre_Destinatario).
export function esEntregaEfectiva(
  g: Pick<Guia, 'estado_guia' | 'es_predoc' | 'es_documentada' | 'es_retorno' | 'es_posible_retorno_otro_periodo' | 'oficina_destino'>
): boolean {
  if (g.es_predoc || g.es_documentada || esRetornoAmplio(g)) return false;
  return isEntregada(g.estado_guia);
}

// Una guía es "retorno" en sentido amplio (para conteos de retorno) si es
// explícitamente un retorno O un posible retorno de otro periodo.
// Trata como "retorno" no solo lo marcado explícitamente (es_retorno,
// es_posible_retorno_otro_periodo), sino también cualquier guía cuya
// oficina destino caiga en la Región "VIRTUAL" (UPS *, QUIKEN, QUERETARO,
// CALL CENTER, REEXPEDICIONES — ver REGIONES_POR_OFICINA más abajo).
// Estas oficinas son pases/redirecciones, no destinos reales, así que se
// excluyen de "Guías Procesadas" con el mismo criterio que un retorno.
// Como esta función ya se usa en esGuiaOriginal(), efectividadPorCampo(),
// temporalidadPorCampo(), el Histograma, etc., extenderla aquí propaga la
// regla a toda la app sin tener que tocar cada lugar por separado.
export function esRetornoAmplio(g: Pick<Guia, 'es_retorno' | 'es_posible_retorno_otro_periodo' | 'oficina_destino'>): boolean {
  return !!g.es_retorno || !!g.es_posible_retorno_otro_periodo || obtenerRegion(g.oficina_destino) === 'VIRTUAL';
}

// ============================================================
// Catálogo Región (agregado ago-2026, desde REGIONES.xlsx): mapea cada
// oficina destino a su Región operativa. Es un catálogo estático (no
// cambia con cada carga de guías, a diferencia de excepciones_catalogo
// que sí vive en Supabase) — se embebe aquí igual que MESES_ES.
//
// Normaliza mayúsculas/espacios (y usa la misma función normalizarClave()
// ya existente más abajo en este archivo, que además ignora acentos) en
// AMBOS lados (clave del mapa y valor buscado) para que no se rompa por
// variaciones como doble espacio ("MONTERREY  EXT") o mayúsculas
// inconsistentes.
// ============================================================
const REGIONES_POR_OFICINA_RAW: Record<string, string> = {
  'CIUDAD VALLES EXT': 'CONCESIONARIOS',
  'AGUASCALIENTES EXTENDIDA': 'CONCESIONARIOS',
  'MONTERREY  EXT': 'CONCESIONARIOS',
  'ALAMO VERACRUZ': 'CONCESIONARIOS',
  'ALLENDE NL': 'CONCESIONARIOS',
  'CAMARGO': 'CONCESIONARIOS',
  'CHIHUAHUA EXTENDIDAS': 'CONCESIONARIOS',
  'CHINA NL': 'CONCESIONARIOS',
  'CERRO AZUL': 'CONCESIONARIOS',
  'CRUZ SALDIERNA': 'CONCESIONARIOS',
  'CIUDAD MANTE': 'CONCESIONARIOS',
  'NARANJOS VERACRUZ': 'CONCESIONARIOS',
  'MATEHUALA EXT': 'CONCESIONARIOS',
  'DURANGO': 'CONCESIONARIOS',
  'ESTACION MANUEL': 'CONCESIONARIOS',
  'GUACHOCHI': 'CONCESIONARIOS',
  'HIDALGO TAMAULIPAS': 'CONCESIONARIOS',
  'JIMENEZ': 'CONCESIONARIOS',
  'JIMENEZ CUU': 'CONCESIONARIOS',
  'LLERA DE CANALES': 'CONCESIONARIOS',
  'MATEHUALA': 'CONCESIONARIOS',
  'PARRAS COAH': 'CONCESIONARIOS',
  'TUXPAN VERACRUZ': 'CONCESIONARIOS',
  'POZA RICA': 'CONCESIONARIOS',
  'RIO VERDE': 'CONCESIONARIOS',
  'SABINAS COAHUILA': 'CONCESIONARIOS',
  'SABINAS HIDALGO': 'CONCESIONARIOS',
  'SAN FERNANDO': 'CONCESIONARIOS',
  'SOTO LA MARINA': 'CONCESIONARIOS',
  'TAMPICO EXTENDIDA': 'CONCESIONARIOS',
  'TAMAZUNCHALE': 'CONCESIONARIOS',
  'TAMPICO MANTE': 'CONCESIONARIOS',
  'TULA': 'CONCESIONARIOS',
  'VALLE HERMOSO': 'CONCESIONARIOS',
  'VILLAGRAN': 'CONCESIONARIOS',
  'TORREON EXT': 'CONCESIONARIOS',
  'ZACATECAS': 'CONCESIONARIOS',
  'ZACATECAS EXT': 'CONCESIONARIOS',
  'CHIHUAHUA': 'NOROESTE',
  'CIUDAD JUAREZ': 'NOROESTE',
  'CUAUHTEMOC': 'NOROESTE',
  'DELICIAS': 'NOROESTE',
  'PARRAL': 'NOROESTE',
  'TORREON': 'NOROESTE',
  'LEON': 'NORTE CENTRO',
  'CIUDAD DE MEXICO': 'NORTE CENTRO',
  'CIUDAD VALLES': 'NORTE CENTRO',
  'SAN LUIS POTOSI': 'NORTE CENTRO',
  'SAN LUIS POTOSI CENTRO': 'NORTE CENTRO',
  'CIUDAD VICTORIA': 'NORTE CENTRO',
  'TAMPICO CENTRAL': 'NORTE CENTRO',
  'TAMPICO DIVISORIA': 'NORTE CENTRO',
  'MONCLOVA': 'NORESTE',
  'SALTILLO': 'NORESTE',
  'PIEDRAS NEGRAS': 'NORESTE',
  'LINARES': 'NORESTE',
  'MONTERREY': 'NORESTE',
  'MATAMOROS': 'NORESTE',
  'NUEVO LAREDO': 'NORESTE',
  'REYNOSA': 'NORESTE',
  'UPS CHIHUAHUA': 'VIRTUAL',
  'QUIKEN': 'VIRTUAL',
  'UPS SAN LUIS POTOSI': 'VIRTUAL',
  'UPS MONTERREY': 'VIRTUAL',
  'UPS DURANGO': 'VIRTUAL',
  'UPS CIUDAD JUAREZ': 'VIRTUAL',
  'UPS AGUASCALIENTES': 'VIRTUAL',
  'QUERETARO': 'VIRTUAL',
  'CALL CENTER': 'VIRTUAL',
  'REEXPEDICIONES': 'VIRTUAL',
};

// Región GEOGRÁFICA de ciertos concesionarios: en el catálogo de arriba están
// agrupados bajo 'CONCESIONARIOS', pero para efectos de región operativa
// pertenecen a la región indicada aquí. Siguen siendo concesionarios (ver
// esConcesionario / tipoDeOficina): solo cambia la región que se les asigna.
const REGION_GEOGRAFICA_CONCESIONARIO: Record<string, string> = Object.fromEntries(
  Object.entries({
    'MONTERREY EXT': 'NORESTE',
    'CHIHUAHUA EXTENDIDAS': 'NOROESTE',
    'TORREON EXT': 'NOROESTE',
    'PARRAS COAH': 'NOROESTE',
    'CIUDAD VALLES EXT': 'NORTE CENTRO',
    'MATEHUALA': 'NORTE CENTRO',
    'MATEHUALA EXT': 'NORTE CENTRO',
  }).map(([k, v]) => [normalizarClave(k), v])
);

// Concesionarios = las entradas del catálogo marcadas 'CONCESIONARIOS' (aunque
// luego se les asigne una región geográfica).
const ES_CONCESIONARIO: Set<string> = new Set([
  ...Object.entries(REGIONES_POR_OFICINA_RAW)
    .filter(([, v]) => v === 'CONCESIONARIOS')
    .map(([k]) => normalizarClave(k)),
  ...Object.keys(REGION_GEOGRAFICA_CONCESIONARIO),
]);

const REGIONES_POR_OFICINA: Record<string, string> = {
  ...Object.fromEntries(Object.entries(REGIONES_POR_OFICINA_RAW).map(([k, v]) => [normalizarClave(k), v])),
  ...REGION_GEOGRAFICA_CONCESIONARIO,
};

export function esConcesionario(oficina: string | null | undefined): boolean {
  return !!oficina && ES_CONCESIONARIO.has(normalizarClave(oficina));
}

export function obtenerRegion(oficina: string | null | undefined): string {
  if (!oficina) return 'SIN REGIÓN';
  return REGIONES_POR_OFICINA[normalizarClave(oficina)] || 'SIN REGIÓN';
}

// Compatibilidad: devuelve la región geográfica del concesionario si está
// definida arriba, o null. (obtenerRegion() ya la devuelve directamente.)
export function regionGeograficaDeConcesionario(oficina: string | null | undefined): string | null {
  if (!oficina) return null;
  return REGION_GEOGRAFICA_CONCESIONARIO[normalizarClave(oficina)] || null;
}

export function obtenerRegionGeografica(oficina: string | null | undefined): string {
  return obtenerRegion(oficina);
}

// Región que usan los reportes (Consolidado, Resumen Ejecutivo, Informe) para
// agrupar oficinas: la región del catálogo. Los concesionarios con región
// geográfica asignada (Monterrey Ext, Chihuahua Ext, Torreón Ext, Parras,
// Ciudad Valles Ext, Matehuala y Matehuala Ext) cuentan dentro de su región y
// ya NO en el bloque 'CONCESIONARIOS'; el resto de concesionarios sigue ahí.
// (esConcesionario / tipoDeOficina conservan el tipo de plaza aparte.)
export function regionDeReporte(oficina: string | null | undefined): string {
  return obtenerRegion(oficina);
}

// ============================================================
// Catálogo Ciclo (agregado ago-2026, desde CICLOS.xlsx): mapea cada
// Estado_Guia a la etapa del proceso (ciclo) en la que se encuentra.
// Solo cubre estados que corresponden a guías ABIERTAS (en tránsito);
// ENTREGADA/DEVOLUCION/CANCELADA/PRE-DOCUMENTADA no tienen ciclo porque
// no forman parte del pipeline de tránsito — ver isAbiertaPorEstado().
// ============================================================
const CICLOS_POR_ESTADO_RAW: Record<string, string> = {
  'DOCUMENTADA': 'Entrada',
  'VENDIDA': 'Entrada',
  'MOSTRADOR': 'Entrada',
  'RECOLECTADA': 'Entrada',
  'PLATAFORMA': 'Distribución',
  'EN CONTENEDOR': 'Distribución',
  'EMBARCADA': 'Distribución',
  'TRANSBORDADA': 'Distribución',
  'DESEMBARCADA': 'Recepción',
  'LISTO PARA ENTREGAR': 'Recepción',
  'EN RUTA': 'Ruta',
  'EXCEPCION': 'Ruta',
  'EN ALMACEN': 'Resguardo',
  'ENTREGADA': 'Cierre',
  'DEVOLUCION': 'Cierre',
};

const CICLOS_POR_ESTADO: Record<string, string> = Object.fromEntries(
  Object.entries(CICLOS_POR_ESTADO_RAW).map(([k, v]) => [normalizarClave(k), v])
);

// Orden real del pipeline operativo, usado para ordenar tablas/gráficos
// de forma cronológica en vez de alfabética o por volumen.
export const ORDEN_CICLOS = ['Entrada', 'Distribución', 'Recepción', 'Ruta', 'Resguardo', 'Cierre', 'SIN CICLO'];

// ============================================================
// Área Responsable por Ciclo — tabla de escalamiento confirmada por el
// usuario (sep-2026): quién debe atender una guía según en qué ciclo del
// pipeline operativo se encuentra ahora mismo, no según un responsable
// fijo por nivel de alerta.
//
//   Captura       → NO RECIBIDA (aún ni se documenta, PRE-DOCUMENTADA)
//   Entrada       → ORIGEN (oficina/concesionario que la documentó)
//   Distribución  → CEDIS (en tránsito entre plazas, no una oficina con
//                   nombre propio — se identifica por el ciclo mismo)
//   Recepción/Ruta/Resguardo/Cierre → DESTINO (oficina/concesionario
//                   destino final)
// ============================================================
export type AreaResponsable = 'NO RECIBIDA' | 'ORIGEN' | 'CEDIS' | 'DESTINO';

const AREA_RESPONSABLE_POR_CICLO: Record<string, AreaResponsable> = {
  'Captura': 'NO RECIBIDA',
  'Entrada': 'ORIGEN',
  'Distribución': 'CEDIS',
  'Recepción': 'DESTINO',
  'Ruta': 'DESTINO',
  'Resguardo': 'DESTINO',
  'Cierre': 'DESTINO',
};

export function obtenerAreaResponsable(estado: string | null | undefined): AreaResponsable {
  const ciclo = obtenerCiclo(estado);
  return AREA_RESPONSABLE_POR_CICLO[ciclo] || 'DESTINO';
}

// 'Oficina' u 'Concesionario' según el catálogo de regiones (la región
// 'CONCESIONARIOS' es la única señal que ya teníamos para esto — no hay
// un catálogo de Tipo separado).
export function tipoDeOficina(oficina: string | null | undefined): 'Oficina' | 'Concesionario' {
  return esConcesionario(oficina) ? 'Concesionario' : 'Oficina';
}

// Texto de responsable para el correo de alertas — combina Área
// Responsable (de dónde depende la acción, según el ciclo actual de la
// guía) con el nombre real y tipo (Oficina/Concesionario) de la plaza
// correspondiente. CEDIS no tiene nombre de oficina propio — se
// identifica con el ciclo mismo (ej. "CEDIS — Distribución").
export function textoResponsablePorCiclo(
  g: Pick<Guia, 'estado_guia' | 'of_origen' | 'oficina_destino'>
): string {
  const area = obtenerAreaResponsable(g.estado_guia);
  const ciclo = obtenerCiclo(g.estado_guia);
  if (area === 'NO RECIBIDA') return `Origen (aún no documentada): ${g.of_origen || '—'}`;
  if (area === 'CEDIS') return `CEDIS — ${ciclo}`;
  if (area === 'ORIGEN') return `${tipoDeOficina(g.of_origen)} de Origen: ${g.of_origen || '—'}`;
  return `${tipoDeOficina(g.oficina_destino)} Destino: ${g.oficina_destino || '—'}`;
}

export function obtenerCiclo(estado: string | null | undefined): string {
  if (!estado) return 'SIN CICLO';
  return CICLOS_POR_ESTADO[normalizarClave(estado)] || 'SIN CICLO';
}

// ============================================================
// Pivot Región → Oficina (filas) × Estado (columnas) — usado en el
// Reporte Ejecutivo Consolidado y en el resumen rápido de Abiertas del
// propio módulo. Vive aquí (no en un componente) para que ambos lugares
// compartan exactamente el mismo cálculo, en vez de duplicarlo.
// ============================================================
export interface FilaOficinaPorEstado {
  oficina: string;
  total: number;
  porEstado: Record<string, number>;
}
export interface FilaRegionPorEstado {
  region: string;
  total: number;
  oficinas: FilaOficinaPorEstado[];
}
export interface ResumenAbiertasPorEstado {
  regiones: FilaRegionPorEstado[];
  estados: string[]; // columnas, en el orden en que deben mostrarse
}

export function agruparPorRegionOficinaEstado(lista: Guia[]): ResumenAbiertasPorEstado {
  const porRegion: Record<string, Record<string, Record<string, number>>> = {};
  const estadosSet = new Set<string>();

  lista.forEach((g) => {
    const region = obtenerRegion(g.oficina_destino);
    const oficina = g.oficina_destino || 'SIN OFICINA';
    const estado = g.estado_guia || 'SIN ESTADO';
    estadosSet.add(estado);
    if (!porRegion[region]) porRegion[region] = {};
    if (!porRegion[region][oficina]) porRegion[region][oficina] = {};
    porRegion[region][oficina][estado] = (porRegion[region][oficina][estado] || 0) + 1;
  });

  // Columnas ordenadas por su Ciclo (Entrada→Distribución→Recepción→
  // Ruta→Resguardo) y luego alfabético.
  const estados = [...estadosSet].sort((a, b) => {
    const ca = ORDEN_CICLOS.indexOf(obtenerCiclo(a));
    const cb = ORDEN_CICLOS.indexOf(obtenerCiclo(b));
    if (ca !== cb) return ca - cb;
    return a.localeCompare(b);
  });

  const regiones = Object.entries(porRegion)
    .map(([region, oficinasObj]) => {
      const oficinas = Object.entries(oficinasObj)
        .map(([oficina, porEstado]) => ({
          oficina,
          total: Object.values(porEstado).reduce((s, v) => s + v, 0),
          porEstado,
        }))
        .sort((a, b) => b.total - a.total);
      const total = oficinas.reduce((s, o) => s + o.total, 0);
      return { region, total, oficinas };
    })
    .sort((a, b) => b.total - a.total);

  return { regiones, estados };
}

// Conteo simple por Ciclo (Entrada/Distribución/Recepción/Ruta/
// Resguardo), en el orden real del pipeline — para el resumen rápido de
// Abiertas/Retornos del propio módulo Abiertas.
export function agruparPorCiclo(lista: Guia[]): Array<{ ciclo: string; total: number }> {
  const conteo: Record<string, number> = {};
  lista.forEach((g) => {
    const ciclo = obtenerCiclo(g.estado_guia);
    conteo[ciclo] = (conteo[ciclo] || 0) + 1;
  });
  return ORDEN_CICLOS.filter((c) => conteo[c]).map((ciclo) => ({ ciclo, total: conteo[ciclo] }));
}

// ============================================================
// Temporalidad por campo (oficina/entidad/región/cliente/etc.): 4
// promedios de días (Doc→Plataforma, Plataforma→1ra Ruta, RecibidoOficina
// →1ra Ruta, Plataforma→Confirmación) y el semáforo de "vida de la guía"
// (máximo 15 días desde Plataforma hasta que se resuelve — entregada o
// devuelta — usando HOY como referencia mientras sigue abierta),
// desglosados por grupo. Se usa en Efectividad (pantalla) y en los PDFs
// de Informe Logístico / Reporte de Efectividad — vive aquí (no en un
// módulo) para que ambos lugares compartan exactamente el mismo cálculo.
// ============================================================
export interface FilaTemporalidad {
  key: string;
  docPlataforma: number | null;
  nDocPlataforma: number;
  plataformaRuta: number | null;
  nPlataformaRuta: number;
  recibofRuta: number | null;
  nRecibofRuta: number;
  plataformaConfirmacion: number | null;
  nPlataformaConfirmacion: number;
  recibofConfirmacion: number | null;
  nRecibofConfirmacion: number;
  verde: number;
  rojo: number;
  sinDato: number;
  pctVerde: number | null;
  // Promedio (en días) de la "vida" real de la guía: Plataforma → entrega
  // (Confirmación) o, si fue devolución, entrega del RETORNO — o HOY si
  // sigue abierta. Es el compañero numérico de pctVerde (mismo dato de
  // base, expresado como promedio en vez de % dentro del límite de 15d).
  promedioVidaDias: number | null;
  total: number;
}

// Índice guía→fila propia del retorno (es_retorno=true), construido del
// set MÁS COMPLETO de guías disponible (antes de excluir retornos) — un
// retorno casi siempre vive en una oficina distinta a la de la devolución
// original, así que este mapa debe construirse UNA VEZ arriba y pasarse
// hacia abajo, nunca reconstruirse desde un subconjunto ya filtrado por
// oficina/región (se perdería la fila del retorno).
export function construirRetornoPorGuia(guias: Guia[]): Map<string, Guia> {
  const map = new Map<string, Guia>();
  guias.forEach((g) => {
    if (g.es_retorno && g.guia) map.set(g.guia, g);
  });
  return map;
}

// Fecha en la que se considera "resuelta" una devolución para efectos de
// temporalidad: el ciclo real es Plataforma (guía original) → Entrega o
// Devolución → Retorno. Si hay devolución, el reloj de los 15 días NO se
// detiene ahí — sigue corriendo hasta que el RETORNO se entrega. Prioridad:
// 1) Fila propia del retorno en este corte (es_retorno=true, vía
//    retorno_guia) — si está entregada, su F_Confirmación/F_Entrega/
//    Último Movimiento; si sigue abierta, HOY (mismo trato que cualquier
//    guía abierta — el reloj sigue corriendo).
// 2) Sin fila propia: usa el estado/fecha embebidos (retorno_estado /
//    retorno_f_entrega — misma fuente que retornoEstaEntregado()).
// 3) Sin ninguna confirmación de entrega del retorno: HOY (aún en
//    proceso, no se excluye del cálculo).
function fechaFinDevolucion(
  g: Pick<Guia, 'retorno_guia' | 'retorno_estado' | 'retorno_f_entrega' | 'f_entrega' | 'f_historia'>,
  retornoPorGuia: Map<string, Guia>,
  hoyIso: string
): string | null {
  const filaRetornoPropia = g.retorno_guia ? retornoPorGuia.get(g.retorno_guia) : undefined;
  if (filaRetornoPropia) {
    if (isEntregada(filaRetornoPropia.estado_guia)) {
      return filaRetornoPropia.f_confirmacion || filaRetornoPropia.f_entrega || filaRetornoPropia.f_historia || hoyIso;
    }
    return hoyIso;
  }
  if ((g.retorno_estado || '').toUpperCase() === 'ENTREGADA') {
    return g.retorno_f_entrega || g.f_entrega || g.f_historia || hoyIso;
  }
  return hoyIso;
}

// Días desde "Recibido Oficina" hasta que la guía se RESUELVE:
//   - Entregada (incluye retornos ya entregados, mismo campo estado_guia):
//     usa F_Confirmación.
//   - Devolución: usa F_Confirmación también — ahí se registra la fecha
//     en que se creó la devolución (confirmado, no necesita vincularse
//     con la fila del retorno para este cálculo en particular).
//   - Todo lo demás (sigue abierta, sea original o retorno en tránsito):
//     mide contra HOY, el reloj sigue corriendo.
// Usada en Guías y Abiertas para la columna "RecibOf → Entrega/Dev. (d)".
export function diasRecibidoOficinaHastaResolucion(
  g: Pick<Guia, 'recibido_oficina' | 'estado_guia' | 'f_confirmacion' | 'es_devolucion'>
): number | null {
  const hoyIso = new Date().toISOString().slice(0, 10);
  const resuelta = isEntregada(g.estado_guia) || g.es_devolucion;
  const fechaFin = resuelta ? g.f_confirmacion : hoyIso;
  return diasEntreFechas(g.recibido_oficina, fechaFin);
}

export function temporalidadDe(
  lista: Guia[],
  retornoPorGuia: Map<string, Guia> = new Map()
): Omit<FilaTemporalidad, 'key'> {
  const acc = {
    docPlataforma: [] as number[],
    plataformaRuta: [] as number[],
    recibofRuta: [] as number[],
    plataformaConfirmacion: [] as number[],
    recibofConfirmacion: [] as number[],
  };
  let verde = 0;
  let rojo = 0;
  let sinDato = 0;
  const vidaDias: number[] = [];
  const hoyIso = new Date().toISOString().slice(0, 10);

  lista.forEach((g) => {
    const a = diasEntreFechas(g.f_documentacion, g.fecha_plataforma);
    if (a !== null) acc.docPlataforma.push(a);
    const b = diasEntreFechas(g.fecha_plataforma, g.primera_ruta);
    if (b !== null) acc.plataformaRuta.push(b);
    const c = diasEntreFechas(g.recibido_oficina, g.primera_ruta);
    if (c !== null) acc.recibofRuta.push(c);
    // "RecibOf → Confirmación": mismo criterio de resolución que usa
    // diasRecibidoOficinaHastaResolucion() para la columna de Guías/
    // Abiertas — entregada o devolución usa F_Confirmación, todo lo demás
    // (sigue abierta) mide contra HOY. Reutilizamos esa misma función para
    // no duplicar el criterio en dos lugares.
    const cConf = diasRecibidoOficinaHastaResolucion(g);
    if (cConf !== null) acc.recibofConfirmacion.push(cConf);
    // "Plataforma → Confirmación": mismo criterio que "RecibOf → Confirmación"
    // (diasRecibidoOficinaHastaResolucion) — entregada o devolución usa la
    // F_Confirmación PROPIA de la guía (en una devolución es la fecha en que
    // se confirmó la devolución), y todo lo demás (sigue abierta) se mide
    // contra HOY. A diferencia de "Vida", NO espera a que se entregue el
    // retorno: Vida = Plataforma → entrega del retorno ligado, así que en
    // las devoluciones Vida es siempre >= Plataforma → Confirmación. Antes
    // esta columna copiaba el criterio de Vida (fechaFinDevolucion) y los
    // dos indicadores salían idénticos.
    const resueltaPropia = isEntregada(g.estado_guia) || g.es_devolucion;
    const fechaConfirmacionOAbierta = resueltaPropia ? g.f_confirmacion : hoyIso;
    const d = diasEntreFechas(g.fecha_plataforma, fechaConfirmacionOAbierta);
    if (d !== null) acc.plataformaConfirmacion.push(d);

    // Fecha de referencia según el desenlace de la guía. Las que SIGUEN
    // ABIERTAS se miden contra HOY — el reloj sigue corriendo, no se
    // excluyen del cálculo solo porque aún no se resuelven. Para
    // devoluciones, el fin real del ciclo es cuando se entrega el RETORNO
    // (ver fechaFinDevolucion), no la devolución en sí.
    let fechaFin: string | null;
    if (isEntregada(g.estado_guia)) {
      fechaFin = g.f_confirmacion;
    } else if (g.es_devolucion) {
      fechaFin = fechaFinDevolucion(g, retornoPorGuia, hoyIso);
    } else {
      fechaFin = hoyIso;
    }
    const vida = diasEntreFechas(g.fecha_plataforma, fechaFin);
    if (vida === null) {
      sinDato++;
    } else {
      vidaDias.push(vida);
      if (vida <= 15) verde++;
      else rojo++;
    }
  });

  const promedio = (arr: number[]): number | null =>
    arr.length ? Number((arr.reduce((s, v) => s + v, 0) / arr.length).toFixed(1)) : null;
  const totalClasificadas = verde + rojo;

  return {
    docPlataforma: promedio(acc.docPlataforma),
    nDocPlataforma: acc.docPlataforma.length,
    plataformaRuta: promedio(acc.plataformaRuta),
    nPlataformaRuta: acc.plataformaRuta.length,
    recibofRuta: promedio(acc.recibofRuta),
    nRecibofRuta: acc.recibofRuta.length,
    plataformaConfirmacion: promedio(acc.plataformaConfirmacion),
    nPlataformaConfirmacion: acc.plataformaConfirmacion.length,
    recibofConfirmacion: promedio(acc.recibofConfirmacion),
    nRecibofConfirmacion: acc.recibofConfirmacion.length,
    verde,
    rojo,
    sinDato,
    pctVerde: totalClasificadas ? Number(((verde / totalClasificadas) * 100).toFixed(1)) : null,
    promedioVidaDias: promedio(vidaDias),
    total: lista.length,
  };
}

// Mismo filtro base que efectividadPorCampo (sin retornos/predoc/documentada)
// para que ambas tablas describan el mismo universo de guías.
export function temporalidadPorCampo(
  guiasIn: Guia[],
  campo: keyof Guia | ((g: Guia) => string | null),
  retornoPorGuia?: Map<string, Guia>
): FilaTemporalidad[] {
  const mapa = retornoPorGuia ?? construirRetornoPorGuia(guiasIn);
  const guias = guiasIn.filter((g) => !esRetornoAmplio(g) && !g.es_predoc && !g.es_documentada);
  const grupos: Record<string, Guia[]> = {};
  guias.forEach((g) => {
    const key = (typeof campo === 'function' ? campo(g) : (g[campo] as string)) || 'SIN DATO';
    if (!grupos[key]) grupos[key] = [];
    grupos[key].push(g);
  });
  return Object.entries(grupos)
    .map(([key, lista]) => ({ key, ...temporalidadDe(lista, mapa) }))
    .sort((a, b) => b.total - a.total);
}

// ============================================================
// Efectividad + Temporalidad combinadas en una sola fila por grupo —
// usada para el reporte PDF de Efectividad, que necesita ambas métricas
// juntas en una sola tabla (en vez de dos secciones separadas) para no
// ser tan extenso. isEntregada/isAbiertaPorEstado/calcularEfectividad ya
// están definidas más arriba en este mismo archivo.
// ============================================================
export interface FilaEfectividadTemporalidad extends FilaTemporalidad {
  entregadas: number;
  devoluciones: number;
  abiertas: number;
  efectividad: number | null;
}

function efectividadYTemporalidadDe(
  lista: Guia[],
  retornoPorGuia: Map<string, Guia> = new Map()
): Omit<FilaEfectividadTemporalidad, 'key'> {
  const entregadas = lista.filter((g) => isEntregada(g.estado_guia)).length;
  const devoluciones = lista.filter((g) => g.es_devolucion).length;
  const abiertas = lista.filter((g) => isAbiertaPorEstado(g)).length;
  const efectividad = calcularEfectividad(entregadas, devoluciones, abiertas);
  return { entregadas, devoluciones, abiertas, efectividad, ...temporalidadDe(lista, retornoPorGuia) };
}

export function efectividadYTemporalidadPorCampo(
  guiasIn: Guia[],
  campo: keyof Guia | ((g: Guia) => string | null),
  retornoPorGuia?: Map<string, Guia>
): FilaEfectividadTemporalidad[] {
  const mapa = retornoPorGuia ?? construirRetornoPorGuia(guiasIn);
  const guias = guiasIn.filter((g) => !esRetornoAmplio(g) && !g.es_predoc && !g.es_documentada);
  const grupos: Record<string, Guia[]> = {};
  guias.forEach((g) => {
    const key = (typeof campo === 'function' ? campo(g) : (g[campo] as string)) || 'SIN DATO';
    if (!grupos[key]) grupos[key] = [];
    grupos[key].push(g);
  });
  return Object.entries(grupos)
    .map(([key, lista]) => ({ key, ...efectividadYTemporalidadDe(lista, mapa) }))
    .sort((a, b) => b.total - a.total);
}

// Jerarquía Región → Oficinas, cada una con sus propias métricas de
// efectividad + temporalidad — para la tabla única combinada del PDF.
export interface FilaRegionOficina extends FilaEfectividadTemporalidad {
  oficinas: FilaEfectividadTemporalidad[];
}

export function efectividadTemporalidadPorRegionOficina(guias: Guia[]): FilaRegionOficina[] {
  // Se construye UNA vez, desde el set completo recibido, y se reutiliza
  // en el desglose por oficina — de lo contrario, al filtrar por región
  // antes de volver a llamar efectividadYTemporalidadPorCampo, se perdería
  // la fila del retorno si vive en una región distinta.
  const mapa = construirRetornoPorGuia(guias);
  const porRegion = efectividadYTemporalidadPorCampo(guias, (g) => obtenerRegion(g.oficina_destino), mapa);
  return porRegion.map((r) => ({
    ...r,
    oficinas: efectividadYTemporalidadPorCampo(
      guias.filter((g) => obtenerRegion(g.oficina_destino) === r.key),
      'oficina_destino',
      mapa
    ),
  }));
}

// ============================================================
// Tendencia mensual de una métrica (Efectividad % o % dentro de 15 días
// de Temporalidad), total o desglosada por Top N grupos de un campo
// (cliente, oficina, etc.) — un punto por mes por serie. Usada tanto en
// pantalla (gráficos de línea en Efectividad) como en el PDF del Reporte
// de Efectividad, para que ambos compartan exactamente el mismo cálculo.
// ============================================================
export interface PuntoTendencia {
  mes: string;
  [serie: string]: string | number | null;
}

function valorMetricaTendencia(
  lista: Guia[],
  metrica: 'efectividad' | 'temporalidad' | 'volumen',
  retornoPorGuia: Map<string, Guia>
): number | null {
  if (metrica === 'efectividad') {
    const entregadas = lista.filter((g) => isEntregada(g.estado_guia)).length;
    const devoluciones = lista.filter((g) => g.es_devolucion).length;
    const abiertas = lista.filter((g) => isAbiertaPorEstado(g)).length;
    return calcularEfectividad(entregadas, devoluciones, abiertas);
  }
  if (metrica === 'volumen') return lista.length;
  return temporalidadDe(lista, retornoPorGuia).pctVerde;
}

export function tendenciaMensualPorCampo(
  guiasIn: Guia[],
  campo: keyof Guia | ((g: Guia) => string | null) | null,
  metrica: 'efectividad' | 'temporalidad' | 'volumen',
  topN = 6
): { datos: PuntoTendencia[]; series: string[] } {
  // Se construye del set COMPLETO recibido (antes de excluir retornos),
  // para que la fila propia del retorno se pueda encontrar aunque caiga
  // en un mes u oficina distinta a la de su devolución original.
  const retornoPorGuia = construirRetornoPorGuia(guiasIn);
  const guias = guiasIn.filter((g) => !esRetornoAmplio(g) && !g.es_predoc && !g.es_documentada);

  const porMes: Record<string, Guia[]> = {};
  guias.forEach((g) => {
    const mes = (g.f_documentacion || '').slice(0, 7);
    if (!mes) return;
    if (!porMes[mes]) porMes[mes] = [];
    porMes[mes].push(g);
  });
  const meses = Object.keys(porMes).sort();

  if (!campo) {
    const datos: PuntoTendencia[] = meses.map((mes) => ({ mes, TOTAL: valorMetricaTendencia(porMes[mes], metrica, retornoPorGuia) }));
    return { datos, series: ['TOTAL'] };
  }

  const valorCampo = (g: Guia): string => (typeof campo === 'function' ? campo(g) : (g[campo] as string)) || 'SIN DATO';

  // Top N grupos por volumen TOTAL del corte (no por mes) para que la
  // misma serie represente lo mismo en todos los puntos de la línea.
  const volumenPorGrupo: Record<string, number> = {};
  guias.forEach((g) => {
    const key = valorCampo(g);
    volumenPorGrupo[key] = (volumenPorGrupo[key] || 0) + 1;
  });
  const topGrupos = Object.entries(volumenPorGrupo)
    .sort((a, b) => b[1] - a[1])
    .slice(0, topN)
    .map(([k]) => k);

  const datos: PuntoTendencia[] = meses.map((mes) => {
    const punto: PuntoTendencia = { mes };
    const listaMes = porMes[mes];
    topGrupos.forEach((grupo) => {
      const sub = listaMes.filter((g) => valorCampo(g) === grupo);
      punto[grupo] = sub.length ? valorMetricaTendencia(sub, metrica, retornoPorGuia) : null;
    });
    return punto;
  });

  return { datos, series: topGrupos };
}

// ============================================================
// Formatea un periodo YYYY-MM a texto legible ("Mayo 2026")
// ============================================================
const MESES_ES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];

export function formatearPeriodo(yyyyMm: string | null | undefined): string {
  if (!yyyyMm) return 'No especificado';
  const [anio, mes] = yyyyMm.split('-');
  const idx = parseInt(mes, 10) - 1;
  if (idx < 0 || idx > 11 || !anio) return yyyyMm;
  const nombre = MESES_ES[idx];
  return `${nombre.charAt(0).toUpperCase()}${nombre.slice(1)} ${anio}`;
}

// ============================================================
// Formatea una fecha YYYY-MM-DD a texto legible ("13 de agosto")
// ============================================================
export function formatearDia(yyyyMmDd: string | null | undefined): string {
  if (!yyyyMmDd) return 'No especificado';
  const [anio, mes, dia] = yyyyMmDd.split('-');
  const idx = parseInt(mes, 10) - 1;
  if (idx < 0 || idx > 11 || !anio || !dia) return yyyyMmDd;
  return `${parseInt(dia, 10)} de ${MESES_ES[idx]}`;
}

// ============================================================
// Facturación: tarifas por tipo de guía
// ============================================================
export const TARIFA_ENTREGA_ORIGINAL = 100; // guía original entregada
export const TARIFA_RETORNO_ENTREGADO = 40; // guía de retorno entregada

export interface ItemFacturable {
  guia: string;
  tipo: 'ENTREGA_ORIGINAL' | 'DEVOLUCION' | 'POSIBLE_RETORNO_OTRO_PERIODO' | 'RETORNO_ENTREGADO';
  tarifa: number;
  oficina: string;
  entidad: string;
  mes: string; // YYYY-MM
  fecha: string | null;
}

// Determina qué guías son facturables y a qué tarifa.
// - ENTREGA_ORIGINAL ($100): guía original entregada, no devolución, no retorno
// - DEVOLUCION ($40): toda guía marcada como DEVOLUCION se factura al autorizarse,
//   sin importar si el retorno físico ya llegó o sigue pendiente
// - POSIBLE_RETORNO_OTRO_PERIODO ($40): guías con mismo Cliente_Paga=Nombre_Destinatario
//   sin vínculo explícito en este corte; KPI separado, no se duplica con DEVOLUCION
// - RETORNO_ENTREGADO ($100): se cobra en cuanto el retorno queda GENERADO
//   (la guía de devolución trae un número de guía de retorno asignado,
//   campo `retorno_guia`) — no se espera a que el paquete llegue
//   físicamente de vuelta (`retorno_estado = ENTREGADA`). El nombre interno
//   del tipo se mantiene por compatibilidad, pero en la UI se muestra como
//   "Retornos Generados".
export function calcularItemsFacturables(guias: Guia[], tarifas?: { tarifa_entrega_original: number; tarifa_devolucion: number; tarifa_retorno_entregado: number; tarifa_posible_retorno: number }): ItemFacturable[] {
  const T_ENTREGA = tarifas?.tarifa_entrega_original ?? TARIFA_ENTREGA_ORIGINAL;
  const T_DEV = tarifas?.tarifa_devolucion ?? TARIFA_RETORNO_ENTREGADO;
  const T_RETORNO = tarifas?.tarifa_retorno_entregado ?? TARIFA_ENTREGA_ORIGINAL;
  const T_POSIBLE = tarifas?.tarifa_posible_retorno ?? TARIFA_RETORNO_ENTREGADO;

  const items: ItemFacturable[] = [];

  guias.forEach((g) => {
    if (g.es_devolucion) {
      const fecha = g.f_historia;
      items.push({
        guia: g.guia,
        tipo: 'DEVOLUCION',
        tarifa: T_DEV,
        oficina: g.oficina_destino || 'SIN OFICINA',
        entidad: g.entidad_destinatario || 'SIN ENTIDAD',
        mes: (fecha || '').slice(0, 7),
        fecha,
      });

      // Se factura el retorno en cuanto SE GENERA (queda asignado un número
      // de guía de retorno), no cuando el paquete físicamente llega de
      // vuelta. `retorno_guia` se asigna al momento de la devolución, así
      // que la fecha de facturación es la misma que la de la devolución.
      if (g.retorno_guia) {
        items.push({
          guia: g.guia,
          tipo: 'RETORNO_ENTREGADO',
          tarifa: T_RETORNO,
          oficina: g.oficina_destino || 'SIN OFICINA',
          entidad: g.entidad_destinatario || 'SIN ENTIDAD',
          mes: (fecha || '').slice(0, 7),
          fecha,
        });
      }
    } else if (g.es_posible_retorno_otro_periodo) {
      const fecha = g.f_entrega || g.f_historia;
      items.push({
        guia: g.guia,
        tipo: 'POSIBLE_RETORNO_OTRO_PERIODO',
        tarifa: T_POSIBLE,
        oficina: g.oficina_destino || 'SIN OFICINA',
        entidad: g.entidad_destinatario || 'SIN ENTIDAD',
        mes: (fecha || '').slice(0, 7),
        fecha,
      });
    } else if (!g.es_predoc && !g.es_documentada && !g.es_retorno && isEntregada(g.estado_guia)) {
      const fecha = g.f_entrega || g.f_historia;
      items.push({
        guia: g.guia,
        tipo: 'ENTREGA_ORIGINAL',
        tarifa: T_ENTREGA,
        oficina: g.oficina_destino || 'SIN OFICINA',
        entidad: g.entidad_destinatario || 'SIN ENTIDAD',
        mes: (fecha || '').slice(0, 7),
        fecha,
      });
    }
  });

  return items;
}

// ============================================================
// Nivel de alerta según días sin movimiento (basado en F_Historia)
// ============================================================
export interface NivelAlerta {
  nivel: 'normal' | 'alerta' | 'investigacion' | 'critico';
  etiqueta: string;
  color: string;
}

export function nivelAlertaPorDias(dias: number | null): NivelAlerta {
  if (dias === null) return { nivel: 'normal', etiqueta: '', color: '#94A3B8' };
  if (dias >= 14) return { nivel: 'critico', etiqueta: 'Estado crítico: se requiere acción inmediata', color: '#DC2626' };
  if (dias >= 7) return { nivel: 'investigacion', etiqueta: 'Iniciar investigación inmediata', color: '#7C3AED' };
  if (dias >= 3) return { nivel: 'alerta', etiqueta: 'Alerta de guía sin movimiento', color: '#EA7C1A' };
  return { nivel: 'normal', etiqueta: '', color: '#94A3B8' };
}

// ============================================================
// Semáforo de días sin movimiento (agregado ago-2026) — 4 niveles con
// acción y responsable definidos según la tabla de escalamiento
// operativo. DISTINTO de nivelAlertaPorDias() de arriba (que usa otros
// umbrales — 3/7/14 días — y alimenta accionEfectiva()/el módulo
// Acciones): este semáforo tiene su propia tabla de umbrales (1-2 / 3
// / 4 / 5+) y es el que se muestra en Abiertas (columna "Seguimiento") y
// dispara las notificaciones + el historial persistente
// (alertas_guia_historial).
//
// IMPORTANTE: este cálculo es una PREVISUALIZACIÓN automática — indica
// qué acción correspondería según los días sin movimiento de HOY, pero
// NO significa que esa alerta ya se haya enviado. El conteo real de
// alertas enviadas vive únicamente en alertas_guia_historial (columna
// "Alerta Registrada" en pantalla), y solo avanza cuando alguien
// efectivamente registra el envío — nunca automáticamente.
// ============================================================
export interface NivelSemaforo {
  nivel: 'VERDE' | 'AMARILLO' | 'NARANJA' | 'ROJO';
  etiquetaAlerta: string; // "1ª alerta" / "2ª alerta" / "3ª alerta" / '' para verde
  accion: string;
  responsable: string;
  color: string;
}

// Info fija por nivel de alerta (etiqueta/acción/responsable/color) —
// compartida entre el semáforo calculado por DÍAS (calcularSemaforoGuia,
// "¿qué tan urgente se ve HOY?") y la secuencia real de alertas YA
// REGISTRADAS (nivelPorSecuenciaAlertas, "¿cuántas veces se ha alertado
// esta guía de verdad?") — son dos cosas distintas que antes se
// mezclaban: el color de hoy NO significa que ya hubo una alerta previa.
export const INFO_NIVEL_ALERTA: Record<
  'AMARILLO' | 'NARANJA' | 'ROJO' | 'CERRADO',
  { etiquetaAlerta: string; accion: string; responsable: string; color: string }
> = {
  AMARILLO: {
    etiquetaAlerta: 'Primera alerta',
    accion: 'Iniciar investigación (ubicar última plaza/circuito que escaneó la guía)',
    responsable: 'Jefe de oficina',
    color: '#EAB308',
  },
  NARANJA: {
    etiquetaAlerta: 'Segunda alerta',
    accion: 'Solicitar evidencia fotográfica del paquete y notificar posible cobro al responsable',
    responsable: 'Jefe de circuitos / Jefe de plataforma',
    color: '#EA7C1A',
  },
  ROJO: {
    etiquetaAlerta: 'Tercera alerta',
    accion: 'Cierre del caso y cobro al responsable',
    responsable: 'Gerente de operaciones',
    color: '#DC2626',
  },
  // 4ª etapa de la cadena (morada): se alcanza por SECUENCIA (la guía ya
  // tiene 3 alertas registradas), no por días sin movimiento — por eso
  // calcularSemaforoGuia() no la devuelve. Se guarda en el historial con
  // nivel 'CERRADO' (el mismo valor que ya usaba el botón "Cerrar").
  CERRADO: {
    etiquetaAlerta: 'Cierre del caso',
    accion: 'CIERRE DEL CASO: Cobro al responsable por falta de respuesta y/o movimiento',
    responsable: 'Gerente de operaciones',
    color: '#7C3AED',
  },
};

export function calcularSemaforoGuia(dias: number | null): NivelSemaforo {
  if (dias === null || dias <= 2) {
    return {
      nivel: 'VERDE',
      etiquetaAlerta: '',
      accion: 'Monitoreo normal',
      responsable: 'Supervisor de operaciones',
      color: '#0B9B67',
    };
  }
  if (dias === 3) return { nivel: 'AMARILLO', ...INFO_NIVEL_ALERTA.AMARILLO };
  if (dias === 4) return { nivel: 'NARANJA', ...INFO_NIVEL_ALERTA.NARANJA };
  return { nivel: 'ROJO', ...INFO_NIVEL_ALERTA.ROJO };
}

// Nivel de la PRÓXIMA alerta a REGISTRAR para una guía, según cuántas
// alertas YA tiene registradas en su historial (alertas_guia_historial)
// — no según el color/días de hoy. La primera vez que se registra una
// alerta para una guía SIEMPRE es la 1ª (Amarillo), sin importar si ya
// lleva 8 días sin movimiento; la secuencia 1ª→2ª→3ª depende
// exclusivamente del historial real, nunca del semáforo calculado.
export function nivelPorSecuenciaAlertas(
  alertasPrevias: number
): 'AMARILLO' | 'NARANJA' | 'ROJO' | 'CERRADO' {
  if (alertasPrevias <= 0) return 'AMARILLO';
  if (alertasPrevias === 1) return 'NARANJA';
  if (alertasPrevias === 2) return 'ROJO';
  // Con 3 alertas ya registradas, la siguiente etapa es el CIERRE DEL CASO
  // (morado) — antes se repetía el rojo indefinidamente.
  return 'CERRADO';
}

// ============================================================
// Etiqueta única de "Seguimiento" para una guía — combina el semáforo
// calculado (días sin movimiento) con el historial REAL registrado:
//
// - Si NO hay ninguna alerta registrada todavía: muestra una descripción
//   neutral del nivel ("Seguimiento normal/puntual/urgente/crítico") —
//   NUNCA dice "1ª/2ª/3ª alerta", para no insinuar que ya se envió algo
//   que en realidad nadie ha registrado.
// - Si YA hay a al menos una alerta registrada (en alertas_guia_historial):
//   se reemplaza por el conteo real ("1 alerta", "2 alertas", etc.),
//   porque en ese punto sí hay algo concreto que reportar.
// - Si el caso está cerrado (último evento = CERRADO): muestra "Cerrado".
//
// Se centraliza aquí (en vez de duplicarlo en cada módulo) para que
// AbiertasModule y el Reporte Ejecutivo/Excel usen exactamente el mismo
// criterio.
// ============================================================
export interface EtiquetaSeguimiento {
  texto: string;
  color: string;
}

const TEXTO_SEGUIMIENTO_POR_NIVEL: Record<NivelSemaforo['nivel'], string> = {
  VERDE: 'Seguimiento normal',
  AMARILLO: 'Seguimiento puntual',
  NARANJA: 'Seguimiento urgente',
  ROJO: 'Seguimiento crítico',
};

export function calcularEtiquetaSeguimiento(
  dias: number | null,
  alertasRegistradas: number,
  cerrado: boolean
): EtiquetaSeguimiento {
  if (cerrado) return { texto: 'Cerrado', color: '#7C3AED' };
  const semaforo = calcularSemaforoGuia(dias);
  if (alertasRegistradas > 0) {
    return {
      texto: `${alertasRegistradas} alerta${alertasRegistradas === 1 ? '' : 's'}`,
      color: semaforo.color,
    };
  }
  return { texto: TEXTO_SEGUIMIENTO_POR_NIVEL[semaforo.nivel], color: semaforo.color };
}

// ============================================================
// Acción efectiva de una guía: la del catálogo si existe (calculada al
// momento de la carga, a partir de sus excepciones), y si no hay ninguna
// —el caso de una guía LISTO PARA ENTREGAR / EN ALMACEN sin ninguna
// excepción registrada— cae a una acción derivada de sus días sin
// movimiento. Esto importa porque `accion_recomendada` se calcula UNA
// SOLA VEZ al importar el Excel (a partir de las excepciones, que no
// cambian), mientras que "días sin movimiento" se recalcula cada vez que
// se abre el panel (cambia todos los días) — sin este fallback, una guía
// que se queda quieta sin que nunca le registren una excepción nunca
// aparecería en Acciones ni se podría alertar sobre ella, aunque lleve
// semanas varada.
export function accionEfectiva(
  g: Pick<Guia, 'accion_recomendada' | 'dias_sin_movimiento'>
): string {
  if (g.accion_recomendada) return g.accion_recomendada;
  const nivel = nivelAlertaPorDias(g.dias_sin_movimiento).nivel;
  if (nivel === 'critico' || nivel === 'investigacion') return 'INVESTIGAR';
  if (nivel === 'alerta') return 'ALERTAR A OFICINA';
  return '';
}

// ============================================================
// Extrae las excepciones no vacías de una guía, en orden
// ============================================================
export function getExcepciones(g: Pick<Guia, 'excepcion_1' | 'excepcion_2' | 'excepcion_3' | 'excepcion_4' | 'excepcion_5'>): string[] {
  return [g.excepcion_1, g.excepcion_2, g.excepcion_3, g.excepcion_4, g.excepcion_5]
    .map((e) => (e || '').trim())
    .filter(Boolean);
}

// ============================================================
// Última excepción de la cadena, CON su fecha (F_Excepcion_N). Recorre
// las 5 columnas en reversa y devuelve la última que tenga contenido —
// es la excepción "vigente" de la guía en este momento, junto con la
// fecha en que se registró. Si la guía no tiene ninguna excepción,
// devuelve ambos campos en null.
// ============================================================
export interface UltimaExcepcion {
  nombre: string | null;
  fecha: string | null;
}

export function ultimaExcepcion(
  g: Pick<
    Guia,
    | 'excepcion_1'
    | 'excepcion_2'
    | 'excepcion_3'
    | 'excepcion_4'
    | 'excepcion_5'
    | 'f_excepcion_1'
    | 'f_excepcion_2'
    | 'f_excepcion_3'
    | 'f_excepcion_4'
    | 'f_excepcion_5'
  >
): UltimaExcepcion {
  const slots: Array<[string | null, string | null]> = [
    [g.excepcion_1, g.f_excepcion_1],
    [g.excepcion_2, g.f_excepcion_2],
    [g.excepcion_3, g.f_excepcion_3],
    [g.excepcion_4, g.f_excepcion_4],
    [g.excepcion_5, g.f_excepcion_5],
  ];
  for (let i = slots.length - 1; i >= 0; i--) {
    const [nombre, fecha] = slots[i];
    if (nombre && nombre.trim()) return { nombre: nombre.trim(), fecha };
  }
  return { nombre: null, fecha: null };
}

// Quita el sufijo numérico (" 2", " 3") para agrupar por excepción "base".
// Exportada porque se reutiliza en el KPI de excepciones (y en el de
// motivos de devolución) para agrupar cadenas como AUSENCIA / AUSENCIA 2 /
// AUSENCIA 3 en una sola categoría "AUSENCIA".
export function baseExcepcion(e: string): string {
  return e.replace(/\s+\d+$/, '').trim().toUpperCase();
}

// ============================================================
// Clasifica una excepción (ya en su forma "base", sin el sufijo numérico
// de cadena) según a quién es atribuible: al CLIENTE/destinatario (una
// decisión o circunstancia de su lado), a la OPERACIÓN (algo que AFIMEX
// pudo controlar: datos mal capturados, falla de unidad, ruta, etc.), o a
// un factor EXTERNO (clima, emergencias — ni cliente ni operación).
//
// ⚠️ Esta es una propuesta inicial basada en el nombre de cada excepción,
// NO una definición validada con el cliente — se armó con sentido común
// para poder mostrar el desglose en el Informe Logístico, pero KIKI (o
// cualquier cliente) puede tener un criterio distinto para casos como
// "AUSENCIA" (¿cuenta como decisión del destinatario, o como que la
// operación no coordinó bien el horario?). Ajustar estas listas es la
// forma de corregir la clasificación sin tocar el resto de la lógica.
// ============================================================
export type CategoriaExcepcion = 'cliente' | 'operacion' | 'externo';

const EXCEPCIONES_ATRIBUIBLES_CLIENTE = new Set([
  'CLIENTE CANCELO',
  'CLIENTE CANCELÓ',
  'CLIENTE SOLICITA CAMBIO A OCURRE',
  'CLIENTE SOLICITA FECHA FUTURA DE ENTREGA',
  'SIN DINERO',
  'COD RECHAZADO',
  'ENTREGA COD FUTURA',
  'NO ORDENO PAQUETE',
  'NO QUIERE PAQUETE',
  'RECHAZO POR PEDIDO DUPLICADO',
  'RECHAZO POR RETRASO EN ENTREGA',
  'VACACIONES',
  'SIN ACCESO',
  'AUSENCIA',
  // Confirmado por el cliente (KIKI): datos de domicilio mal proporcionados
  // por el destinatario, no error de captura de la operación.
  'DATOS INCOMPLETOS',
  'CALLE INEXISTENTE',
  'FALTA CALLE',
  'NUMERO INEXISTENTE',
  'FALTA NUMERO',
  // Confirmado por el usuario (sep-2026): no son atribuibles a la
  // operación — dependen del destinatario/domicilio proporcionado, no de
  // una falla operativa de AFIMEX.
  'DESCONOCIDO EN EL DOMICILIO',
  'DOMICILIO DESHABITADO',
  'FUERA DE HORARIO DE RECIBO',
  'CERRADO',
  'CIUDAD INCORRECTA',
  'COD ELEVADO',
]);

const EXCEPCIONES_FACTOR_EXTERNO = new Set(['MAL CLIMA', 'EMERGENCIA']);

export function categoriaExcepcion(nombreBase: string): CategoriaExcepcion {
  const n = nombreBase.toUpperCase().trim();
  if (EXCEPCIONES_FACTOR_EXTERNO.has(n)) return 'externo';
  if (EXCEPCIONES_ATRIBUIBLES_CLIENTE.has(n)) return 'cliente';
  // Todo lo que no esté en las listas de arriba se asume atribuible a la
  // operación (datos incompletos, falla de unidad, horario de ruta
  // excedido, calle/número/ciudad incorrectos, área remota, etc.) — es el
  // "resto" por default, ya que en general son cosas que si se hubieran
  // hecho bien desde el inicio, no habrían pasado.
  return 'operacion';
}

// Top N valores de un campo (oficina, entidad, ciudad, etc.) por cantidad
// de guías, útil para rankings tipo "top oficinas con más excepciones".
export function topPorCampo<T>(
  lista: T[],
  obtenerValor: (item: T) => string | null | undefined,
  top: number = 10
): Array<{ key: string; count: number }> {
  const conteo: Record<string, number> = {};
  lista.forEach((item) => {
    const v = (obtenerValor(item) || '').trim();
    if (!v) return;
    conteo[v] = (conteo[v] || 0) + 1;
  });
  return Object.entries(conteo)
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, top);
}

// ============================================================
// Top N ciudades que MÁS tardan en resolver (Recibido Oficina →
// Confirmación, mismo criterio que "Top Oficinas — Días para Entregar"
// vía diasRecibidoOficinaHastaResolucion), con el código postal más
// frecuente de esa ciudad como referencia. Se acota a guías ORIGINALES
// (esGuiaOriginal) con al menos `minGuias` guías para no dejar que una
// ciudad con 1-2 guías atípicas domine el ranking.
// ============================================================
export function topCiudadesPorDiasEntrega(
  guias: Guia[],
  top: number = 5,
  minGuias: number = 5
): Array<{
  ciudad: string;
  cp: string | null;
  promedioDias: number;
  totalGuias: number;
  // Cifras PROPIAS del CP principal (solo las guías de ese CP) — son las
  // mismas que muestra topCodigosPostalesPorDiasEntrega() para ese CP.
  // promedioDias/totalGuias son de TODA la ciudad (todos sus CP).
  cpGuias: number;
  cpPromedioDias: number | null;
}> {
  const grupos: Record<string, { cps: Record<string, number[]>; dias: number[] }> = {};
  guias
    .filter((g) => esGuiaOriginal(g))
    .forEach((g) => {
      const ciudad = (g.ciudad_destinatario || '').trim();
      if (!ciudad) return;
      const dias = diasRecibidoOficinaHastaResolucion(g);
      if (dias === null) return;
      if (!grupos[ciudad]) grupos[ciudad] = { cps: {}, dias: [] };
      grupos[ciudad].dias.push(dias);
      const cp = (g.cp_destinatario || '').trim();
      if (cp) (grupos[ciudad].cps[cp] ||= []).push(dias);
    });

  return Object.entries(grupos)
    .map(([ciudad, { cps, dias }]) => {
      const cpPrincipal = Object.entries(cps).sort((a, b) => b[1].length - a[1].length)[0];
      const cpDias = cpPrincipal?.[1] ?? [];
      return {
        ciudad,
        cp: cpPrincipal?.[0] ?? null,
        promedioDias: Number((dias.reduce((s, d) => s + d, 0) / dias.length).toFixed(1)),
        totalGuias: dias.length,
        cpGuias: cpDias.length,
        cpPromedioDias: cpDias.length ? Number((cpDias.reduce((s, d) => s + d, 0) / cpDias.length).toFixed(1)) : null,
      };
    })
    .filter((f) => f.totalGuias >= minGuias)
    .sort((a, b) => b.promedioDias - a.promedioDias)
    .slice(0, top);
}

// Igual que topCiudadesPorDiasEntrega(), pero agrupado por CÓDIGO POSTAL
// (CP_Destino) en vez de por ciudad — más granular, ya que una misma
// ciudad puede tener varias colonias/CP con tiempos de entrega muy
// distintos entre sí.
export function topCodigosPostalesPorDiasEntrega(
  guias: Guia[],
  top: number = 10,
  minGuias: number = 5
): Array<{ cp: string; ciudad: string | null; promedioDias: number; totalGuias: number }> {
  const grupos: Record<string, { ciudades: Record<string, number>; dias: number[] }> = {};
  guias
    .filter((g) => esGuiaOriginal(g))
    .forEach((g) => {
      const cp = (g.cp_destinatario || '').trim();
      if (!cp) return;
      const dias = diasRecibidoOficinaHastaResolucion(g);
      if (dias === null) return;
      if (!grupos[cp]) grupos[cp] = { ciudades: {}, dias: [] };
      grupos[cp].dias.push(dias);
      const ciudad = (g.ciudad_destinatario || '').trim();
      if (ciudad) grupos[cp].ciudades[ciudad] = (grupos[cp].ciudades[ciudad] || 0) + 1;
    });

  return Object.entries(grupos)
    .map(([cp, { ciudades, dias }]) => {
      const ciudadMasFrecuente = Object.entries(ciudades).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      return {
        cp,
        ciudad: ciudadMasFrecuente,
        promedioDias: Number((dias.reduce((s, d) => s + d, 0) / dias.length).toFixed(1)),
        totalGuias: dias.length,
      };
    })
    .filter((f) => f.totalGuias >= minGuias)
    .sort((a, b) => b.promedioDias - a.promedioDias)
    .slice(0, top);
}

// ============================================================
// Top N ciudades con más EXCEPCIONES atribuibles al cliente (ver
// categoriaExcepcion) — solo la última excepción de cada guía cuenta
// (igual que el resto de los conteos de excepciones de la app), para no
// contar varias veces la misma guía si acumuló excepciones intermedias.
// ============================================================
export function topCiudadesPorRechazosCliente(
  guias: Guia[],
  top: number = 5
): Array<{ ciudad: string; count: number }> {
  // Mismo universo base que calcularResumenExcepciones: excluye predoc,
  // documentada, cancelada y en ruta — para no contar ciudades a partir
  // de guías que ni siquiera deberían considerarse "con excepción".
  const relevantes = guias.filter(
    (g) => !g.es_predoc && !g.es_documentada && !isCancelada(g.estado_guia) && !isEnRuta(g.estado_guia) && getExcepciones(g).length > 0
  );
  const conteo: Record<string, number> = {};
  relevantes.forEach((g) => {
    const ciudad = (g.ciudad_destinatario || '').trim();
    if (!ciudad) return;
    const excs = getExcepciones(g);
    const ultima = excs[excs.length - 1];
    if (categoriaExcepcion(baseExcepcion(ultima)) !== 'cliente') return;
    conteo[ciudad] = (conteo[ciudad] || 0) + 1;
  });
  return Object.entries(conteo)
    .map(([key, count]) => ({ ciudad: key, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, top);
}

// Cuenta, agrupando por baseExcepcion(), la ÚLTIMA excepción de la cadena
// de cada guía (la vigente). Es la pieza compartida detrás del "Top 10 por
// Tipo" del módulo Excepciones y del "Top 10 Motivos" de Devoluciones —
// en ambos casos AUSENCIA / AUSENCIA 2 / AUSENCIA 3 cuentan como una sola
// categoría "AUSENCIA".
function topTiposAgrupados<T extends Pick<Guia, 'excepcion_1' | 'excepcion_2' | 'excepcion_3' | 'excepcion_4' | 'excepcion_5'>>(
  lista: T[],
  top: number = 10
): Array<{ key: string; count: number }> {
  const conteo: Record<string, number> = {};
  lista.forEach((g) => {
    const excs = getExcepciones(g);
    const ultima = excs[excs.length - 1];
    if (!ultima) return;
    const base = baseExcepcion(ultima);
    conteo[base] = (conteo[base] || 0) + 1;
  });
  return Object.entries(conteo)
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, top);
}

// ============================================================
// KPI de Excepciones — usado en el módulo Excepciones, y en versión
// resumida en Resumen y Efectividad.
//
// La agrupación por "tipo" (AUSENCIA, AUSENCIA 2, AUSENCIA 3 → AUSENCIA)
// aplica SOLO a este cálculo — el resto del módulo Excepciones (tabla,
// filtro, ranking general por ubicación) sigue mostrando cada variante
// de la cadena por separado, sin agrupar.
// ============================================================
export interface ResumenExcepciones {
  total: number; // guías consideradas (excluye predoc, canceladas, en ruta; requiere al menos 1 excepción)
  porTipo: Array<{ key: string; count: number }>; // agrupado por baseExcepcion — esta ES el "Top 10 de excepciones"
  porOficina: Array<{ key: string; count: number }>;
  porEntidad: Array<{ key: string; count: number }>;
}

export function calcularResumenExcepciones(
  guias: Pick<
    Guia,
    | 'estado_guia'
    | 'es_predoc'
    | 'es_documentada'
    | 'oficina_destino'
    | 'entidad_destinatario'
    | 'excepcion_1'
    | 'excepcion_2'
    | 'excepcion_3'
    | 'excepcion_4'
    | 'excepcion_5'
  >[],
  top: number = 10
): ResumenExcepciones {
  const relevantes = guias.filter(
    (g) =>
      !g.es_predoc &&
      !g.es_documentada &&
      !isCancelada(g.estado_guia) &&
      !isEnRuta(g.estado_guia) &&
      getExcepciones(g).length > 0
  );

  return {
    total: relevantes.length,
    porTipo: topTiposAgrupados(relevantes, top),
    porOficina: topPorCampo(relevantes, (g) => g.oficina_destino, top),
    porEntidad: topPorCampo(relevantes, (g) => g.entidad_destinatario, top),
  };
}

// ============================================================
// Resumen de Devoluciones — mismo espíritu que ResumenExcepciones, para
// el módulo Devoluciones y sus versiones resumidas en Resumen y
// Efectividad. "porMotivo" agrupa la última excepción de la cadena igual
// que en excepciones (AUSENCIA / AUSENCIA 2 / AUSENCIA 3 → AUSENCIA).
// ============================================================
export interface ResumenDevoluciones {
  total: number;
  porOficina: Array<{ key: string; count: number }>;
  porEntidad: Array<{ key: string; count: number }>;
  porMotivo: Array<{ key: string; count: number }>;
}

export function calcularResumenDevoluciones(
  guias: Pick<
    Guia,
    | 'es_devolucion'
    | 'oficina_destino'
    | 'entidad_destinatario'
    | 'excepcion_1'
    | 'excepcion_2'
    | 'excepcion_3'
    | 'excepcion_4'
    | 'excepcion_5'
  >[],
  top: number = 10
): ResumenDevoluciones {
  const devoluciones = guias.filter((g) => g.es_devolucion);

  return {
    total: devoluciones.length,
    porOficina: topPorCampo(devoluciones, (g) => g.oficina_destino, top),
    porEntidad: topPorCampo(devoluciones, (g) => g.entidad_destinatario, top),
    porMotivo: topTiposAgrupados(devoluciones, top),
  };
}

// ============================================================
// REGLA DE ACCIÓN — replica la lógica getAccion() del HTML original
// ============================================================

// Normaliza un nombre de excepción para comparar: quita acentos, mayúsculas,
// colapsa espacios. Los exports de OPS a veces vienen sin acentos
// (ej. "FALTA NUMERO" en vez de "FALTA NÚMERO") y sin esto el cruce contra
// el catálogo fallaba silenciosamente y la guía caía en INVESTIGAR.
export function normalizarClave(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim()
    .replace(/\s+/g, ' ');
}

// Lee un campo de la fila cruda probando varios nombres posibles de columna,
// sin importar mayúsculas/minúsculas ni espacios extra. Necesario porque el
// export de OPS no es consistente entre clientes/cortes: a veces la columna
// se llama "Estado Retorno", a veces "Estado retorno", etc.
export function campoInsensible(r: FilaExcelCruda, ...candidatos: string[]): unknown {
  for (const c of candidatos) {
    if (r[c] !== undefined && r[c] !== null && r[c] !== '') return r[c];
  }
  // Si ninguno calzó exacto, busca entre las claves reales de la fila
  // comparando de forma normalizada (sin acentos, mayúsculas, espacios).
  const objetivos = candidatos.map((c) => normalizarClave(c));
  for (const key of Object.keys(r)) {
    if (objetivos.includes(normalizarClave(key))) {
      const v = r[key];
      if (v !== undefined && v !== null && v !== '') return v;
    }
  }
  return undefined;
}

export function calcularAccion(
  g: Pick<Guia, 'excepcion_1' | 'excepcion_2' | 'excepcion_3' | 'excepcion_4' | 'excepcion_5'>,
  catalogoMap: Record<string, string>
): string {
  const excs = getExcepciones(g);
  if (!excs.length) return '';

  const upper = excs.map((e) => e.toUpperCase());

  // REGLA 0: cualquier excepción de robo → POSIBLE INDEMNIZACIÓN
  if (upper.some((e) => e.includes('ROBO'))) return 'POSIBLE INDEMNIZACIÓN';

  // REGLA 0b: COD RECHAZADO en la cadena → DEVOLVER_COD
  if (upper.some((e) => e.includes('COD RECHAZADO'))) return 'DEVOLVER_COD';

  // REGLA 0c: CLIENTE CANCELO → DEVOLVER_COD
  if (upper.some((e) => e === 'CLIENTE CANCELO')) return 'DEVOLVER_COD';

  // REGLA 1: contar ocurrencias por excepción "base" — 3+ veces → DEVOLVER
  const counts: Record<string, number> = {};
  excs.forEach((e) => {
    const base = baseExcepcion(e);
    counts[base] = (counts[base] || 0) + 1;
  });
  const baseConTresOMas = Object.entries(counts).find(([, n]) => n >= 3);
  if (baseConTresOMas) return 'DEVOLVER';

  // REGLA 2: usar el catálogo según la ÚLTIMA excepción de la cadena
  // (normalizado: el export de OPS a veces pierde acentos, ej. "FALTA NUMERO")
  const ultima = excs[excs.length - 1];
  const accionCatalogo = catalogoMap[normalizarClave(ultima)];
  if (accionCatalogo) return accionCatalogo;

  // REGLA 3: si la última excepción no está en catálogo, marcar para investigar
  return 'INVESTIGAR';
}

// ============================================================
// Días sin movimiento — calculado contra hoy
// ============================================================
export function calcularDiasSinMovimiento(fechaUltimoMovimiento: string | null): number | null {
  if (!fechaUltimoMovimiento) return null;
  const fecha = new Date(fechaUltimoMovimiento);
  if (isNaN(fecha.getTime())) return null;
  const hoy = new Date();
  const diffMs = hoy.getTime() - fecha.getTime();
  return Math.floor(diffMs / (1000 * 60 * 60 * 24));
}

// ============================================================
// Tiempo promedio de entrega: días entre F_Documentacion y F_Entrega
// ============================================================

// Diferencia en días entre dos fechas 'YYYY-MM-DD'. Devuelve null si
// falta alguna fecha, si alguna es inválida, o si la fecha de entrega
// es anterior a la de documentación (dato sucio: se descarta en vez de
// contarlo como negativo, para no distorsionar el promedio).
export function diasEntreFechas(inicio: string | null, fin: string | null): number | null {
  if (!inicio || !fin) return null;
  const dIni = new Date(inicio);
  const dFin = new Date(fin);
  if (isNaN(dIni.getTime()) || isNaN(dFin.getTime())) return null;
  const dias = Math.round((dFin.getTime() - dIni.getTime()) / (1000 * 60 * 60 * 24));
  return dias >= 0 ? dias : null;
}

// ============================================================
// Temporalidad (agregado ago-2026): mide cuánto tarda cada etapa del
// proceso interno de Afimex antes de llegar al destinatario final, usando
// las 3 fechas nuevas del Excel (Fecha Plataforma, Primera Ruta, Recibido
// Oficina) cruzadas con F_Documentacion y F_Confirmacion ya existentes.
//
// Las 4 métricas, en el orden pedido:
// 1. F_Documentacion → Fecha Plataforma: cuánto tarda Afimex en recibir
//    la guía después de documentada por el cliente.
// 2. Fecha Plataforma → Primera Ruta: cuánto tarda en salir a reparto de
//    última milla por primera vez (sin contar transbordos).
// 3. Recibido Oficina → Primera Ruta: cuánto tarda la oficina destino en
//    despacharla a reparto una vez que la recibe.
// 4. Recibido Oficina → F_Confirmacion: cuánto tarda desde que la oficina
//    destino la recibe hasta la confirmación de entrega.
// ============================================================
export interface TemporalidadDias {
  docVsPlataforma: number | null;
  plataformaVsPrimeraRuta: number | null;
  recibidoOfVsPrimeraRuta: number | null;
  recibidoOfVsConfirmacion: number | null;
  recibidoOfVsHoy: number | null;
}

export function calcularTemporalidad(
  g: Pick<Guia, 'f_documentacion' | 'fecha_plataforma' | 'primera_ruta' | 'recibido_oficina' | 'f_confirmacion'>
): TemporalidadDias {
  const hoyIso = new Date().toISOString().slice(0, 10);
  return {
    docVsPlataforma: diasEntreFechas(g.f_documentacion, g.fecha_plataforma),
    plataformaVsPrimeraRuta: diasEntreFechas(g.fecha_plataforma, g.primera_ruta),
    recibidoOfVsPrimeraRuta: diasEntreFechas(g.recibido_oficina, g.primera_ruta),
    recibidoOfVsConfirmacion: diasEntreFechas(g.recibido_oficina, g.f_confirmacion),
    // Solo tiene sentido para guías que SIGUEN ABIERTAS (sin F_Confirmación
    // todavía) — mide cuánto lleva la guía desde que la oficina la recibió,
    // contra HOY. Ver TemporalidadKpis.tsx (prop `variante="abiertas"`).
    recibidoOfVsHoy: diasEntreFechas(g.recibido_oficina, hoyIso),
  };
}

export interface PromedioTemporalidad {
  docVsPlataforma: number | null;
  plataformaVsPrimeraRuta: number | null;
  recibidoOfVsPrimeraRuta: number | null;
  recibidoOfVsConfirmacion: number | null;
  recibidoOfVsHoy: number | null;
  muestras: {
    docVsPlataforma: number;
    plataformaVsPrimeraRuta: number;
    recibidoOfVsPrimeraRuta: number;
    recibidoOfVsConfirmacion: number;
    recibidoOfVsHoy: number;
  };
}
// Promedio de cada métrica de temporalidad sobre una lista de guías (para
// los KPIs de cada módulo). Cada métrica promedia solo sobre las guías
// donde AMBAS fechas de ese par existen — no se penaliza a una métrica
// por datos faltantes en las otras.
export function calcularPromedioTemporalidad(
  guias: Pick<Guia, 'f_documentacion' | 'fecha_plataforma' | 'primera_ruta' | 'recibido_oficina' | 'f_confirmacion'>[]
): PromedioTemporalidad {
  const acc = {
    docVsPlataforma: [] as number[],
    plataformaVsPrimeraRuta: [] as number[],
    recibidoOfVsPrimeraRuta: [] as number[],
    recibidoOfVsConfirmacion: [] as number[],
    recibidoOfVsHoy: [] as number[],
  };
  guias.forEach((g) => {
    const t = calcularTemporalidad(g);
    if (t.docVsPlataforma !== null) acc.docVsPlataforma.push(t.docVsPlataforma);
    if (t.plataformaVsPrimeraRuta !== null) acc.plataformaVsPrimeraRuta.push(t.plataformaVsPrimeraRuta);
    if (t.recibidoOfVsPrimeraRuta !== null) acc.recibidoOfVsPrimeraRuta.push(t.recibidoOfVsPrimeraRuta);
    if (t.recibidoOfVsConfirmacion !== null) acc.recibidoOfVsConfirmacion.push(t.recibidoOfVsConfirmacion);
    if (t.recibidoOfVsHoy !== null) acc.recibidoOfVsHoy.push(t.recibidoOfVsHoy);
  });
  const promedio = (arr: number[]): number | null =>
    arr.length ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(1)) : null;
  return {
    docVsPlataforma: promedio(acc.docVsPlataforma),
    plataformaVsPrimeraRuta: promedio(acc.plataformaVsPrimeraRuta),
    recibidoOfVsPrimeraRuta: promedio(acc.recibidoOfVsPrimeraRuta),
    recibidoOfVsConfirmacion: promedio(acc.recibidoOfVsConfirmacion),
    recibidoOfVsHoy: promedio(acc.recibidoOfVsHoy),
    muestras: {
      docVsPlataforma: acc.docVsPlataforma.length,
      plataformaVsPrimeraRuta: acc.plataformaVsPrimeraRuta.length,
      recibidoOfVsPrimeraRuta: acc.recibidoOfVsPrimeraRuta.length,
      recibidoOfVsConfirmacion: acc.recibidoOfVsConfirmacion.length,
      recibidoOfVsHoy: acc.recibidoOfVsHoy.length,
    },
  };
}

export interface TiempoPromedioEntrega {
  promedioDias: number | null;
  medianaDias: number | null;
  muestras: number; // total de guías usadas en el cálculo (entregadas + abiertas)
  muestrasEntregadas: number;
  muestrasAbiertas: number;
}

// Calcula el tiempo promedio (y mediana) de entrega, en días, desde
// Fecha Plataforma. Incluye DOS grupos de guías (ninguna de las dos es
// retorno ni predoc, en ningún caso):
//
// 1. Entregadas: días hasta F_Confirmacion (tiempo real ya conocido).
// 2. Abiertas: guías que no son entregadas, ni devolución, ni canceladas
//    — siguen en tránsito. Para estas se usa la fecha de HOY en vez de
//    una fecha de confirmación que todavía no existe. Si se excluyeran
//    del cálculo, el KPI solo reflejaría qué tan rápido se entrega lo
//    que YA se entregó, sin castigar lo que lleva mucho tiempo atorado
//    sin resolverse — que es justo lo que este indicador debe capturar.
//
// La mediana se incluye junto al promedio porque unos pocos casos
// extremos (guías con fechas mal capturadas, o abiertas desde hace
// meses) pueden inflar el promedio; la mediana da un segundo dato más
// robusto.
export function calcularTiempoPromedioEntrega(
  guias: Pick<
    Guia,
    | 'estado_guia'
    | 'es_predoc'
    | 'es_documentada'
    | 'es_retorno'
    | 'es_posible_retorno_otro_periodo'
    | 'es_devolucion'
    | 'fecha_plataforma'
    | 'f_confirmacion'
    | 'oficina_destino'
  >[]
): TiempoPromedioEntrega {
  const hoyIso = new Date().toISOString().slice(0, 10);
  const diasEntregadas: number[] = [];
  const diasAbiertas: number[] = [];

  guias.forEach((g) => {
    // Ninguna guía de retorno (explícita, posible de otro periodo, o de
    // oficina virtual), ni pre-documentada, ni documentada entra a este
    // cálculo, en ningún grupo.
    if (g.es_predoc || g.es_documentada || esRetornoAmplio(g)) return;

    if (isEntregada(g.estado_guia)) {
      const dias = diasEntreFechas(g.fecha_plataforma, g.f_confirmacion);
      if (dias !== null) diasEntregadas.push(dias);
      return;
    }

    // No entregada: devoluciones y canceladas quedan fuera del cálculo
    // (no son "tiempo de entrega" en tránsito, son otro desenlace).
    if (g.es_devolucion || isCancelada(g.estado_guia)) return;

    // El resto son guías abiertas: se mide contra hoy.
    const dias = diasEntreFechas(g.fecha_plataforma, hoyIso);
    if (dias !== null) diasAbiertas.push(dias);
  });

  const todos = [...diasEntregadas, ...diasAbiertas];
  if (!todos.length) {
    return { promedioDias: null, medianaDias: null, muestras: 0, muestrasEntregadas: 0, muestrasAbiertas: 0 };
  }

  const promedio = todos.reduce((a, b) => a + b, 0) / todos.length;

  const ordenados = [...todos].sort((a, b) => a - b);
  const mitad = Math.floor(ordenados.length / 2);
  const mediana =
    ordenados.length % 2 !== 0 ? ordenados[mitad] : (ordenados[mitad - 1] + ordenados[mitad]) / 2;

  return {
    promedioDias: Number(promedio.toFixed(1)),
    medianaDias: Number(mediana.toFixed(1)),
    muestras: todos.length,
    muestrasEntregadas: diasEntregadas.length,
    muestrasAbiertas: diasAbiertas.length,
  };
}

// ============================================================
// Efectividad: Entregadas / (Entregadas + Devoluciones + Abiertas)
// ============================================================
export function calcularEfectividad(entregadas: number, devoluciones: number, abiertas: number): number | null {
  const total = entregadas + devoluciones + abiertas;
  if (total <= 0) return null;
  return Number(((entregadas / total) * 100).toFixed(1));
}

export function colorEfectividad(pct: number | null): string {
  if (pct === null) return '#9CA3AF';
  if (pct >= 70) return '#0B9B67';
  if (pct >= 50) return '#EA7C1A';
  return '#DC2626';
}

// ============================================================
// Parsing del Excel a filas normalizadas (usado en /api/cargas/import)
// ============================================================
export interface FilaExcelCruda {
  Guia?: string | number;
  Cliente_Paga?: string;
  Descripcion?: string;
  Oficina_Origen?: string;
  Estado_Guia?: string;
  // Puede traer una nota explícita "DEVOLUCION GUIA: <numero>-<motivo>"
  // que marca esta fila como el retorno real de otra guía — ver
  // tieneNotaDevolucionObservaciones en normalizarFila().
  Observaciones?: string;
  Oficina_Destino?: string;
  Estado_Destinatario?: string;
  Ciudad_Destinatario?: string;
  // Hay dos columnas de CP en el export (CP_Destinatario y CP_Destino) —
  // se usa CP_Destino específicamente (confirmado por el usuario, sep-2026).
  CP_Destino?: string | number;
  F_Historia?: string;
  F_Documentacion?: string;
  F_Entrega?: string;
  F_Confirmacion?: string;
  FPE?: string;
  Nombre_Recibio?: string;
  Nombre_Destinatario?: string;
  D_Tipo_Domicilio?: string;
  COD?: number | string;
  Calificacion?: string;
  Tipo_Entrega?: string;
  Tipo_Guia?: string;
  Excepcion_1?: string;
  Excepcion_2?: string;
  Excepcion_3?: string;
  Excepcion_4?: string;
  Excepcion_5?: string;
  F_Excepcion_1?: string;
  F_Excepcion_2?: string;
  F_Excepcion_3?: string;
  F_Excepcion_4?: string;
  F_Excepcion_5?: string;
  Retorno?: string | number;
  // Nombres reales de columna en el export OPS (verificado contra
  // OPS_MERQ_010726.xlsx): "Estado retorno" en minúscula, y NO existe
  // "Entrega Retorno" — la fecha viene en "Ult Mov Retorno".
  'Estado retorno'?: string;
  'Ult Mov Retorno'?: string;
  // Temporalidad (agregado ago-2026): fechas del proceso interno de
  // Afimex previas a la entrega — ver Guia.fecha_plataforma/primera_ruta/
  // recibido_oficina en types.ts para el significado de cada una.
  'Fecha Plataforma'?: string;
  'Primera Ruta'?: string;
  'Recibido Oficina'?: string;
  [key: string]: unknown;
}

export function parseFechaExcel(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;

  // Date object (SheetJS con dateNF)
  if (v instanceof Date) {
    if (isNaN(v.getTime())) return null;
    const y = v.getFullYear();
    const m = String(v.getMonth() + 1).padStart(2, '0');
    const d = String(v.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  // Número serial de Excel (días desde 1900-01-01, con el bug del año bisiesto de 1900)
  if (typeof v === 'number' && v > 40000 && v < 60000) {
    // Convertir serial a fecha usando la misma referencia que Excel
    const msPerDay = 86400000;
    const excelEpoch = new Date(Date.UTC(1899, 11, 30));
    const d = new Date(excelEpoch.getTime() + v * msPerDay);
    if (isNaN(d.getTime())) return null;
    const y = d.getUTCFullYear();
    const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
    const da = String(d.getUTCDate()).padStart(2, '0');
    return `${y}-${mo}-${da}`;
  }

  if (typeof v === 'string') {
    const s = v.trim();
    if (!s) return null;
    // ISO ya válido
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    // DD-MM-YYYY (formato MX)
    const m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
    if (m) {
      const [, dd, mm, yy] = m;
      return `${yy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`;
    }
    return null;
  }
  return null;
}

// ============================================================
// Construye un mapa numero_guia_original -> numero_guia_retorno, leyendo
// la columna Observaciones de las filas candidatas a retorno (cualquier
// fila que NO esté ella misma en estado DEVOLUCION). El export de OPS casi
// siempre anota ahí un texto tipo "DEVOLUCION GUIA: 56113065-TRES VISITAS",
// donde el número es el folio de la guía original (columna Guia en el
// archivo de devoluciones) y "TRES VISITAS"/"RECHAZO"/etc. es el motivo.
//
// Este vínculo es MÁS CONFIABLE que la columna Retorno cuando esta última
// no viene poblada — validado en cortes reales de sep-2026: 99.9% (7,167
// de 7,171) y 100% (3,543 de 3,543) de las devoluciones de esos cortes
// cruzaron correctamente por esta vía, contra 0% por K_Devolucion (que es
// un ID interno de base de datos, rango numérico distinto al de Guia, y
// nunca ha cruzado en ningún archivo visto hasta ahora).
//
// Se excluyen explícitamente las filas que YA están en estado DEVOLUCION:
// esa misma nota en una devolución identifica un regreso de OTRO periodo
// anterior (ver esPosibleRetornoOtroPeriodo), no que esa fila sea en sí
// misma un retorno físico.
// ============================================================
const REGEX_DEVOLUCION_GUIA = /DEVOLUCION\s+GUIA\s*:\s*(\d+)/i;

export function construirMapaRetornoPorObservaciones(rows: FilaExcelCruda[]): Map<string, string> {
  const map = new Map<string, string>();
  rows.forEach((r) => {
    const estado = String(r.Estado_Guia ?? '').trim();
    if (isDevolucion(estado)) return;
    const m = REGEX_DEVOLUCION_GUIA.exec(String(r.Observaciones ?? ''));
    if (!m) return;
    const guiaOriginal = m[1];
    const guiaRetornoRaw = r.Guia;
    if (guiaRetornoRaw === undefined || guiaRetornoRaw === '') return;
    const guiaRetorno = String(guiaRetornoRaw).trim().replace(/\.0$/, '');
    if (guiaOriginal && guiaRetorno) map.set(guiaOriginal, guiaRetorno);
  });
  return map;
}

// ============================================================
// Construye el conjunto de números de guía que son "guías de retorno":
// aquellos que aparecen en la columna Retorno de una fila que SÍ es una
// devolución real (Estado_Guia = DEVOLUCION), MÁS los que se detectan vía
// construirMapaRetornoPorObservaciones() (respaldo más confiable, ver esa
// función para el detalle). Debe correrse sobre TODAS las filas antes de
// normalizar individualmente.
//
// IMPORTANTE: antes esto se construía a partir de la columna Retorno de
// CUALQUIER fila, sin verificar que esa fila fuera una devolución. Si el
// export de OPS trae esa columna con datos residuales en filas que no son
// devoluciones, guías que no son retornos de nada quedaban marcadas como
// es_retorno=true — eso inflaba el conteo de "ENTREGADA (RETORNO)" en el
// módulo Resumen muy por encima del número real de devoluciones con
// retorno entregado. Restringir a filas con Estado_Guia=DEVOLUCION corrige
// esa causa raíz.
// ============================================================
export function construirSetDeRetornos(rows: FilaExcelCruda[]): Set<string> {
  const set = new Set<string>();
  rows.forEach((r) => {
    const estado = String(r.Estado_Guia ?? '').trim();
    if (!isDevolucion(estado)) return;
    const ret = r.Retorno;
    if (ret !== undefined && ret !== '') {
      // Los números pueden venir como float (123.0) desde Excel; normalizamos
      const num = String(ret).trim().replace(/\.0$/, '');
      if (num) set.add(num);
    }
  });
  construirMapaRetornoPorObservaciones(rows).forEach((guiaRetorno) => set.add(guiaRetorno));
  return set;
}

// ============================================================
// Determina si el retorno de una devolución ya fue entregado.
//
// Prioriza el estado de la FILA FÍSICA del retorno cuando existe en el
// mismo corte (más confiable: es el estatus real y más reciente de esa
// guía en concreto), y solo si esa fila no existe en este corte cae al
// campo `retorno_estado` EMBEBIDO en la guía devuelta — que puede venir
// desactualizado respecto al estatus real más reciente, y es la única
// fuente disponible cuando el retorno físico aún no aparece documentado
// en este archivo.
// ============================================================
export function retornoEstaEntregado(
  devolucion: Pick<Guia, 'retorno_guia' | 'retorno_estado'>,
  filaRetornoPropia: Pick<Guia, 'estado_guia'> | undefined
): boolean {
  if (filaRetornoPropia) return isEntregada(filaRetornoPropia.estado_guia);
  return (devolucion.retorno_estado || '').toUpperCase() === 'ENTREGADA';
}

// ============================================================
// Detecta el cliente y el periodo (mes) de una carga a partir de las
// filas crudas del Excel, cuando no se especificaron manualmente. Vive
// aquí (no en la ruta de la API) porque desde que el Excel se procesa en
// el navegador (para no toparse con el límite de tamaño de payload de
// Vercel), esta lógica corre en el cliente antes de crear la carga.
// ============================================================
export interface DeteccionCarga {
  cliente: string;
  periodo: string | null;
}

export function detectarClienteYPeriodo(
  rows: FilaExcelCruda[],
  clienteManual: string | null,
  periodoManual: string | null
): DeteccionCarga {
  // Cliente: si el archivo trae varios clientes distintos mezclados
  // (Cliente_Paga no es uniforme), no lo etiquetamos con el de la primera
  // fila nada más (sería engañoso en Historial) — se marca como
  // "VARIOS (N)". El dato real de cada guía sigue siendo correcto por
  // fila (columna `cliente` en la tabla `guias`), esto solo afecta la
  // etiqueta de la carga.
  const clientesDistintos = new Set(
    rows.map((r) => String(r.Cliente_Paga ?? '').trim()).filter(Boolean)
  );
  const cliente =
    clienteManual ||
    (clientesDistintos.size > 1
      ? `VARIOS (${clientesDistintos.size})`
      : String(rows[0]?.Cliente_Paga ?? '').trim() || 'SIN CLIENTE');

  // Periodo: si no se especificó manualmente, se deriva automáticamente
  // del mes más frecuente en F_Documentacion (YYYY-MM). Usa parseFechaExcel
  // para soportar fechas como objeto Date, número serial de Excel, o texto
  // en formato MX/ISO — no solo texto ya formateado.
  let periodo = periodoManual;
  if (!periodo) {
    const conteoMeses: Record<string, number> = {};
    rows.forEach((r) => {
      const iso = parseFechaExcel(r.F_Documentacion);
      if (!iso) return;
      const mes = iso.slice(0, 7);
      conteoMeses[mes] = (conteoMeses[mes] || 0) + 1;
    });
    const mesesOrdenados = Object.entries(conteoMeses).sort((a, b) => b[1] - a[1]);
    periodo = mesesOrdenados[0]?.[0] || null;
  }

  return { cliente, periodo };
}

// Convierte el valor crudo de la columna COD a número, sin importar el
// formato con el que venga (algunos exports de OPS traen solo el número,
// otros vienen como texto con prefijo/formato de moneda, ej. "COD$790.00").
// Number() sobre ese texto da NaN, lo que hacía que todos los totales de
// COD salieran en $0.
export function parseCOD(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const limpio = String(raw).replace(/[^0-9.-]/g, '');
  if (!limpio) return null;
  const n = Number(limpio);
  return Number.isFinite(n) ? n : null;
}

// ============================================================
// Determina qué clientes tienen el patrón "Cliente_Paga == Nombre_Destinatario"
// como una práctica DOMINANTE de su negocio (ej. paqueterías que entregan
// a sus propias sucursales/agencias, donde el destinatario queda registrado
// con el nombre de la propia empresa) en vez de como señal real de un
// paquete regresando a quien lo envió.
//
// El criterio es el número de CIUDADES DISTINTAS donde ocurre ese patrón:
// un retorno genuino regresa a un punto concentrado (la bodega/oficina de
// origen del cliente — típicamente 1 a 5 ciudades), mientras que una
// empresa que reparte a su propia red de agencias lo hace en decenas o
// cientos de ciudades distintas. Con datos reales: un cliente de este tipo
// mostró el patrón en 267 ciudades distintas, contra 1-5 en clientes con
// retornos genuinos — la diferencia es contundente y no depende de ajustar
// un porcentaje fino.
// ============================================================
export function construirSetDeClientesConPatronDominante(
  rows: FilaExcelCruda[],
  minCiudadesDistintas: number = 15
): Set<string> {
  const ciudadesPorCliente: Record<string, Set<string>> = {};

  rows.forEach((r) => {
    const clientePaga = String(r.Cliente_Paga ?? '').trim();
    const nombreDestinatario = String(r.Nombre_Destinatario ?? '').trim();
    if (!clientePaga || !nombreDestinatario) return;
    if (clientePaga.toUpperCase() !== nombreDestinatario.toUpperCase()) return;
    const ciudad = String(r.Ciudad_Destinatario ?? '').trim().toUpperCase();
    if (!ciudad) return;
    if (!ciudadesPorCliente[clientePaga]) ciudadesPorCliente[clientePaga] = new Set();
    ciudadesPorCliente[clientePaga].add(ciudad);
  });

  const dominante = new Set<string>();
  Object.entries(ciudadesPorCliente).forEach(([cliente, ciudades]) => {
    if (ciudades.size >= minCiudadesDistintas) dominante.add(cliente);
  });
  return dominante;
}

export function normalizarFila(
  r: FilaExcelCruda,
  catalogoMap: Record<string, string>,
  retornoNumSet: Set<string>,
  clientesConPatronDominante: Set<string> = new Set(),
  mapaRetornoPorObservaciones: Map<string, string> = new Map()
) {
  const guia = String(r.Guia ?? '').trim();
  const nombreRecibio = String(r.Nombre_Recibio ?? '').trim();
  const nombreDestinatario = String(r.Nombre_Destinatario ?? '').trim();
  const clientePaga = String(r.Cliente_Paga ?? '').trim();
  const estado = String(r.Estado_Guia ?? '').trim();

  const esDevolucion = isDevolucion(estado);
  const esPredoc = isPredoc(estado);
  const esDocumentada = isDocumentada(estado);
  // Esta fila ES una guía de retorno EXPLÍCITA si su propio número de guía
  // aparece en la columna Retorno de alguna otra fila del archivo.
  const esRetorno = retornoNumSet.has(guia);

  // Posible retorno de otro periodo: Cliente_Paga == Nombre_Destinatario
  // (el remitente y el destinatario son el mismo nombre), pero SIN vínculo
  // explícito en este archivo. No se cuenta dos veces con es_retorno. Se
  // excluye si el cliente tiene este patrón como práctica dominante (ver
  // construirSetDeClientesConPatronDominante) — para esos clientes, el
  // nombre repetido es su forma normal de operar, no evidencia de retorno.
  //
  // EXCEPCIÓN a la excepción: si Observaciones trae una nota explícita
  // tipo "DEVOLUCION GUIA: 43474975-COD RECHAZADO", esta guía SÍ es un
  // retorno real, sin importar si el cliente está marcado como patrón
  // dominante — es una señal por fila mucho más precisa que el conteo de
  // ciudades. Detectado en corte OPS de agosto 2026: UPS (red propia,
  // reparte en 270+ ciudades a su propio nombre — por eso cae en patrón
  // dominante) SÍ tenía retornos reales marcados así en Observaciones que
  // el patrón dominante estaba bloqueando incorrectamente.
  //
  // IMPORTANTE: nunca se aplica a una fila que YA está en estado
  // DEVOLUCION. "Posible retorno de otro periodo" identifica guías que
  // SON, en sí mismas, el viaje físico de regreso (normalmente en
  // tránsito: EMBARCADA, EN RUTA, etc.) — no la devolución misma. Una
  // devolución cuyas propias Observaciones mencionan un regreso anterior
  // ("esta es el retorno de la guía X") sigue siendo una devolución
  // legítima de ESTE corte; excluirla de "Guías Procesadas"/Devoluciones
  // (vía esGuiaOriginal) mientras "Guías de Retorno" seguía contándola
  // (esa fórmula no pasa por esGuiaOriginal) inflaba "Guías de Retorno"
  // por encima de "Devoluciones" — algo que nunca debería pasar, ya que
  // Guías de Retorno es un subconjunto de Devoluciones por definición.
  const mismoNombreClienteDestinatario =
    !!clientePaga && !!nombreDestinatario && clientePaga.toUpperCase() === nombreDestinatario.toUpperCase();
  const tieneNotaDevolucionObservaciones = /DEVOLUCION\s+GUIA\s*:/i.test(String(r.Observaciones ?? ''));
  const esPosibleRetornoOtroPeriodo =
    !esRetorno &&
    !isDevolucion(estado) &&
    ((mismoNombreClienteDestinatario && !clientesConPatronDominante.has(clientePaga)) ||
      tieneNotaDevolucionObservaciones);

  const excepciones = {
    excepcion_1: String(r.Excepcion_1 ?? '').trim() || null,
    excepcion_2: String(r.Excepcion_2 ?? '').trim() || null,
    excepcion_3: String(r.Excepcion_3 ?? '').trim() || null,
    excepcion_4: String(r.Excepcion_4 ?? '').trim() || null,
    excepcion_5: String(r.Excepcion_5 ?? '').trim() || null,
    f_excepcion_1: parseFechaExcel(r.F_Excepcion_1),
    f_excepcion_2: parseFechaExcel(r.F_Excepcion_2),
    f_excepcion_3: parseFechaExcel(r.F_Excepcion_3),
    f_excepcion_4: parseFechaExcel(r.F_Excepcion_4),
    f_excepcion_5: parseFechaExcel(r.F_Excepcion_5),
  };

  const accion = calcularAccion(excepciones, catalogoMap);
  const fHistoria = parseFechaExcel(r.F_Historia);
  const dias = calcularDiasSinMovimiento(fHistoria);

  // El campo Retorno (en la guía original/devolución) es la referencia
  // al número de guía de retorno asociado, no una guía separada en sí.
  // Si esa columna no viene poblada (frecuente en varios cortes de OPS),
  // se usa como respaldo el mapa construido vía Observaciones — ver
  // construirMapaRetornoPorObservaciones() para el detalle de por qué es
  // más confiable que la propia columna Retorno.
  const retornoGuiaRaw = r.Retorno;
  const retornoGuia =
    retornoGuiaRaw !== undefined && retornoGuiaRaw !== ''
      ? String(retornoGuiaRaw).trim().replace(/\.0$/, '')
      : mapaRetornoPorObservaciones.get(guia) || null;

  return {
    guia,
    cliente: String(r.Cliente_Paga ?? '').trim() || null,
    descripcion: String(r.Descripcion ?? '').trim() || null,
    of_origen: String(r.Oficina_Origen ?? '').trim() || null,
    oficina_destino: String(r.Oficina_Destino ?? '').trim() || null,
    entidad_destinatario: String(r.Estado_Destinatario ?? '').trim() || null,
    ciudad_destinatario: String(r.Ciudad_Destinatario ?? '').trim() || null,
    // Prioriza CP_Destino (confirmado por el usuario, sep-2026); si no
    // viene, usa CP_Destinatario u otras variantes como respaldo.
    cp_destinatario:
      String(
        r.CP_Destino ??
          campoInsensible(r, 'CP_Destinatario', 'CP Destinatario', 'Codigo Postal Destinatario', 'C.P. Destinatario') ??
          ''
      ).trim() || null,
    estado_guia: estado || null,
    tipo_entrega: String(r.Tipo_Entrega ?? '').trim() || null,
    tipo_guia: String(r.Tipo_Guia ?? '').trim() || null,
    f_documentacion: parseFechaExcel(r.F_Documentacion),
    f_historia: fHistoria,
    f_entrega: parseFechaExcel(r.F_Entrega),
    // El export de OPS puede traer esta columna como "F_Confirmacion" o
    // "F_Confirmación" (con acento) según el corte — campoInsensible cubre
    // ambas variantes igual que se hace con "Estado retorno".
    f_confirmacion: parseFechaExcel(campoInsensible(r, 'F_Confirmacion', 'F_Confirmación')),
    fpe: parseFechaExcel(r.FPE),
    // Estas 3 fechas usan campoInsensible (no acceso directo) porque el
    // nombre exacto de la columna ha variado entre archivos (ej. mayúsculas
    // distintas, con/sin espacios) — un acceso directo r['Recibido Oficina']
    // falla en silencio (da undefined, sin error) si el archivo trae el
    // encabezado escrito diferente, dejando TODA la columna vacía sin aviso.
    fecha_plataforma: parseFechaExcel(campoInsensible(r, 'Fecha Plataforma', 'FECHA PLATAFORMA', 'Fecha_Plataforma')),
    primera_ruta: parseFechaExcel(campoInsensible(r, 'Primera Ruta', 'PRIMERA RUTA', 'Primera_Ruta')),
    recibido_oficina: parseFechaExcel(
      campoInsensible(r, 'Recibido Oficina', 'RECIBIDO OFICINA', 'Recibido_Oficina', 'Recibido en Oficina', 'Fecha Recibido Oficina')
    ),
    nombre_recibio: nombreRecibio || null,
    nombre_destinatario: nombreDestinatario || null,
    d_tipo_domicilio: String(r.D_Tipo_Domicilio ?? '').trim() || null,
    cod: parseCOD(r.COD),
    calificacion: String(r.Calificacion ?? '').trim().toUpperCase() || null,
    ...excepciones,
    retorno_guia: retornoGuia,
    retorno_estado: String(campoInsensible(r, 'Estado retorno', 'Estado Retorno') ?? '').trim() || null,
    // La fecha de entrega del retorno viene de la columna "Ult Mov Retorno"
    // (el export real no trae ninguna columna "Entrega Retorno")
    retorno_f_entrega: parseFechaExcel(campoInsensible(r, 'Ult Mov Retorno', 'Ult mov retorno')),
    es_retorno: esRetorno,
    es_posible_retorno_otro_periodo: esPosibleRetornoOtroPeriodo,
    es_devolucion: esDevolucion,
    es_predoc: esPredoc,
    es_documentada: esDocumentada,
    accion_recomendada: accion || null,
    dias_sin_movimiento: dias,
  };
}
