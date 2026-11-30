'use client';

import { useMemo } from 'react';
import { Guia } from '@/lib/types';
import { isEntregada, isAbiertaPorEstado, isCancelada, esGuiaOriginal, esRetornoAmplio, colorEfectividad, calcularEfectividad, getExcepciones, calcularTiempoPromedioEntrega, calcularResumenExcepciones, calcularResumenDevoluciones, retornoEstaEntregado, formatearPeriodo, topPorCampo, categoriaExcepcion, diasEntreFechas, temporalidadPorCampo, topCiudadesPorDiasEntrega, topCodigosPostalesPorDiasEntrega, topCiudadesPorRechazosCliente } from '@/lib/business-logic';
import { guiasDelPeriodoParaIndemnizaciones } from '@/lib/indemnizacionesPeriodo';
import { exportInformeLogisticoPDF, InformeLogisticoData } from '@/lib/export';
import TopListPanel from '@/components/TopListPanel';
import KpiCard from '@/components/KpiCard';
import { useSortableTable } from '@/lib/useSortableTable';
import SortableTh from '@/components/SortableTh';
import { BarChart, Bar, PieChart, Pie, Cell, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts';

const ESTADO_COLORS: Record<string, string> = {
  ENTREGADA: '#0B9B67',
  DEVOLUCION: '#DC2626',
  'EN RUTA': '#1E3A8A',
  'EN ALMACEN': '#EA7C1A',
  'LISTO PARA ENTREGAR': '#831843',
  EMBARCADA: '#0891B2',
  TRANSBORDADA: '#64748B',
};
// Color fijo para CUALQUIER estado marcado como retorno o posible retorno
// de otro periodo, sin importar cuál sea el estado bruto — así toda la
// familia "es un retorno" se reconoce de un vistazo en el pie, en vez de
// mezclarse con los envíos originales bajo el mismo color de su estado.
const COLOR_RETORNO = '#7C3AED';
const COLOR_POSIBLE_RETORNO = '#B45309';
const PALETTE = ['#1E3A8A', '#0B9B67', '#EA7C1A', '#DC2626', '#7C3AED', '#0891B2', '#64748B', '#B45309', '#14532D', '#831843'];

function colorParaEstado(nombre: string): string {
  if (ESTADO_COLORS[nombre]) return ESTADO_COLORS[nombre];
  if (nombre.endsWith('(RETORNO)')) return COLOR_RETORNO;
  if (nombre.endsWith('(POSIBLE RETORNO OTRO PERIODO)')) return COLOR_POSIBLE_RETORNO;
  return '#94A3B8';
}

export default function ResumenModule({
  guias,
  guiasTodas,
  cargaId,
  periodos,
  dia,
}: {
  guias: Guia[];
  guiasTodas?: Guia[];
  cargaId?: string | null;
  periodos?: string[];
  dia?: string | null;
}) {
  // Mapa de guía → fila física del retorno, construido con el set COMPLETO
  // (sin el filtro de oficina/entidad/etc. aplicado), no con `guias` ya
  // filtradas — igual que en el módulo Devoluciones. El retorno de una
  // devolución casi siempre está en una oficina distinta a la de la
  // devolución, así que filtrar por oficina puede hacer que esa fila se
  // caiga del set aunque la devolución sí esté visible.
  const retornoPorGuia = useMemo(() => {
    const map = new Map<string, Guia>();
    (guiasTodas ?? guias).forEach((g) => {
      if (g.es_retorno) map.set(g.guia, g);
    });
    return map;
  }, [guiasTodas, guias]);

  // Guías originales (= "Guías Procesadas": entregadas + devoluciones +
  // abiertas, excluye predoc/documentadas/canceladas/retornos). Se extrae
  // aquí arriba porque además de usarse dentro de `kpis`, es la MISMA base
  // que deben usar los KPIs de Temporalidad y FPE — para que esos números
  // cuadren con "Guías Procesadas" en vez de mezclar predoc/retornos/etc.
  const guiasOriginales = useMemo(() => guias.filter(esGuiaOriginal), [guias]);

  // Temporalidad por Región, para el PDF del Informe Logístico (misma
  // función que usa Efectividad en pantalla — vive en business-logic.ts
  // para que ambos lugares compartan el cálculo exacto).
  // Para el Informe Logístico (reporte de cara al cliente) se agrupa por
  // Entidad del destinatario (geografía real del cliente), no por Región
  // interna de AFIMEX — ver comentario en InformeLogisticoData.
  const temporalidadPorEntidad = useMemo(
    () => temporalidadPorCampo(guias, (g) => g.entidad_destinatario),
    [guias]
  );

  const kpis = useMemo(() => {
    const totalFilas = guias.length;

    // "Guías de retorno": guías devueltas (dentro del universo de Guías
    // Procesadas, esGuiaOriginal) que ya tienen su número de retorno
    // referenciado en la columna Retorno (1 por cada devolución). Se usa
    // `guiasOriginales`, NO `guias` sin filtrar — así "Guías de Retorno"
    // queda estructuralmente acotado a nunca superar "Devoluciones" (es
    // un subconjunto de esa misma métrica por construcción), en vez de
    // depender de que ningún caso raro en la clasificación de retorno
    // se cuele por el lado del conjunto sin filtrar.
    const devolucionesConRetorno = guiasOriginales.filter((g) => g.es_devolucion && g.retorno_guia);
    // Prioriza el estado real de la fila física del retorno (si existe en
    // este corte) sobre el campo embebido retorno_estado, que puede venir
    // desactualizado — ver retornoEstaEntregado() en business-logic.ts.
    // Esto es lo que hace que este número cuadre con "ENTREGADA (RETORNO)"
    // en la tabla de Estados de Guías más abajo.
    const guiasRetornoEntregadas = devolucionesConRetorno.filter((g) =>
      retornoEstaEntregado(g, g.retorno_guia ? retornoPorGuia.get(g.retorno_guia) : undefined)
    ).length;

    // De esas, cuántas además tienen su propia fila física en este archivo
    // (es_retorno=true). Son informativas, no se suman aparte del total.
    const guiasRetornoConFilaPropia = guias.filter((g) => g.es_retorno).length;

    // "Posible retorno de otro periodo": guías cuyo Cliente_Paga = Nombre_Destinatario,
    // SIN vínculo explícito en este archivo (es un concepto separado, no se suma al anterior)
    const posibleRetornoOtroPeriodo = guias.filter((g) => g.es_posible_retorno_otro_periodo);
    const posibleRetornoEntregados = posibleRetornoOtroPeriodo.filter((g) => isEntregada(g.estado_guia)).length;

    // Las predoc, documentadas y canceladas se cuentan directo desde todas
    // las guías (no desde originales, ya las excluimos) — las tres están
    // fuera de los indicadores principales: predoc y documentadas porque
    // ninguna ha iniciado su movimiento real, y canceladas porque no
    // representan operación efectiva ni pendiente.
    const predoc = guias.filter((g) => g.es_predoc).length;
    const documentadas = guias.filter((g) => g.es_documentada).length;
    const canceladas = guias.filter(
      (g) =>
        isCancelada(g.estado_guia) &&
        !esRetornoAmplio(g) &&
        !g.es_predoc &&
        !g.es_documentada
    ).length;

    const entregadas = guiasOriginales.filter((g) => isEntregada(g.estado_guia)).length;
    const devoluciones = guiasOriginales.filter((g) => g.es_devolucion).length;
    const abiertas = guiasOriginales.filter((g) => isAbiertaPorEstado(g)).length;

    // "Retornos abiertos": devoluciones cuyo paquete de retorno TODAVÍA no
    // llega (retorno_estado distinto de ENTREGADA). No son "guías abiertas"
    // (esas son guías originales en tránsito) — son un bucket aparte, pero
    // sí cuentan como pendiente/no efectivo para el cálculo de efectividad.
    // El criterio de pertenencia al período es el de la GUÍA ORIGINAL (la
    // devolución), no el del retorno — una devolución de agosto sigue
    // siendo "de agosto" aunque su retorno se resuelva o documente en
    // septiembre. `devolucionesConRetorno` ya viene de `guiasOriginales`
    // (= `guias`, ya filtrado por período), así que no hace falta (ni es
    // correcto) filtrar también por la fecha del retorno.
    const retornosAbiertos = devolucionesConRetorno.length - guiasRetornoEntregadas;

    const efectividad = calcularEfectividad(entregadas, devoluciones, abiertas);

    // Tiempo promedio (y mediana) de entrega, en días, desde F_Documentacion
    // hasta F_Entrega — solo guías entregadas que no son retorno.
    const tiempoEntrega = calcularTiempoPromedioEntrega(guias);

    // "Total sin duplicadas": originales (ya sin predoc/documentada/
    // canceladas) + posible retorno + predoc + documentadas + canceladas.
    // Para que el cuadre de filas sea transparente.
    const totalSinDuplicadas =
      guiasOriginales.length + posibleRetornoOtroPeriodo.length + predoc + documentadas + canceladas;

    return {
      totalFilas,
      totalSinDuplicadas,
      totalOriginales: guiasOriginales.length,
      guiasRetornoConFilaPropia,
      totalGuiasRetorno: devolucionesConRetorno.length,
      guiasRetornoEntregadas,
      guiasRetornoPendientes: retornosAbiertos,
      retornosAbiertos,
      totalPosibleRetornoOtroPeriodo: posibleRetornoOtroPeriodo.length,
      posibleRetornoEntregados,
      entregadas,
      devoluciones,
      abiertas,
      canceladas,
      predoc,
      documentadas,
      efectividad,
      tiempoEntrega,
    };
  }, [guias, retornoPorGuia, guiasOriginales]);

  // Temporalidad general del corte, sobre Guías Procesadas (guiasOriginales)
  // para cuadrar con la métrica principal de volumen. Usa temporalidadPorCampo
  // (business-logic.ts) — la misma función que Efectividad — pasándole
  // explícitamente retornoPorGuia (construido arriba desde el set COMPLETO),
  // porque guiasOriginales ya excluye las filas de retorno y, sin este mapa,
  // temporalidadPorCampo no podría encontrarlas para vincular la devolución
  // con la entrega de su retorno.
  const resumenTemporalidad = useMemo(
    () => temporalidadPorCampo(guiasOriginales, () => 'TOTAL', retornoPorGuia)[0] ?? null,
    [guiasOriginales, retornoPorGuia]
  );

  const estados = useMemo(() => {
    const counts: Record<string, number> = {};
    guias
      // Los retornos (explícitos o posible retorno de otro periodo) se
      // excluyen por completo de este gráfico — mezclados con sufijos
      // "(RETORNO)" quedaba muy saturado con rebanadas diminutas. Su
      // propio desglose vive en las tarjetas de "Guías de Retorno" y
      // "Posible Retorno" más arriba.
      .filter((g) => !g.es_predoc && !g.es_documentada && !esRetornoAmplio(g))
      .forEach((g) => {
        const e = g.estado_guia || 'SIN ESTADO';
        counts[e] = (counts[e] || 0) + 1;
      });
    return Object.entries(counts).sort((a, b) => b[1] - a[1]);
  }, [guias]);

  const topOficinas = useMemo(() => {
    const counts: Record<string, number> = {};
    guias.forEach((g) => {
      const o = g.oficina_destino || 'SIN OFICINA';
      counts[o] = (counts[o] || 0) + 1;
    });
    return Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10);
  }, [guias]);

  const topExcepciones = useMemo(() => {
    const counts: Record<string, number> = {};
    guias.forEach((g) => {
      getExcepciones(g).forEach((e) => {
        counts[e] = (counts[e] || 0) + 1;
      });
    });
    return Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([name, total]) => ({ name, total }));
  }, [guias]);

  // Resumen sencillo de excepciones y devoluciones (Top 5, agrupando
  // cadenas como AUSENCIA/AUSENCIA 2/AUSENCIA 3 en una sola categoría) —
  // misma lógica que el módulo Excepciones y Devoluciones, en versión
  // reducida para una lectura rápida desde Resumen.
  const resumenExcepciones = useMemo(() => calcularResumenExcepciones(guias, 5), [guias]);
  const resumenDevoluciones = useMemo(() => calcularResumenDevoluciones(guias, 5), [guias]);

  const estadosChartData = useMemo(
    () => estados.map(([name, value]) => ({ name, value, color: colorParaEstado(name) })),
    [estados]
  );

  const oficinasChartData = useMemo(
    () => topOficinas.map(([name, total]) => ({ name, total })),
    [topOficinas]
  );

  // Mismo filtro que `estados` (sin predoc, documentada, ni retornos) —
  // es el denominador correcto para los % del pie y su tabla.
  const totalEstadosBase = useMemo(
    () => guias.filter((g) => !g.es_predoc && !g.es_documentada && !esRetornoAmplio(g)).length,
    [guias]
  );
  const estadosOrden = useSortableTable<[string, number]>(estados, (item, key) => {
    if (key === 'estado') return item[0];
    if (key === 'guias') return item[1];
    if (key === 'pct') return totalEstadosBase ? item[1] / totalEstadosBase : 0;
    return null;
  });
  const topOficinasOrden = useSortableTable<[string, number]>(topOficinas, (item, key) => {
    if (key === 'oficina') return item[0];
    if (key === 'guias') return item[1];
    return null;
  });

  // Guías abiertas (originales, en tránsito) por entidad y por oficina —
  // el badge del KPI "Abiertas" ya muestra el total; esto desglosa dónde
  // se concentran, para poder priorizar.
  const guiasAbiertasLista = useMemo(
    () => guias.filter((g) => esGuiaOriginal(g) && isAbiertaPorEstado(g)),
    [guias]
  );
  const abiertasPorEntidad = useMemo(
    () => topPorCampo(guiasAbiertasLista, (g) => g.entidad_destinatario, 10),
    [guiasAbiertasLista]
  );
  const abiertasPorOficina = useMemo(
    () => topPorCampo(guiasAbiertasLista, (g) => g.oficina_destino, 10),
    [guiasAbiertasLista]
  );
  const abiertasPorEntidadChart = useMemo(
    () => abiertasPorEntidad.map(({ key, count }) => ({ name: key, total: count })),
    [abiertasPorEntidad]
  );
  const abiertasPorOficinaChart = useMemo(
    () => abiertasPorOficina.map(({ key, count }) => ({ name: key, total: count })),
    [abiertasPorOficina]
  );
  const abiertasEntidadOrden = useSortableTable<{ key: string; count: number }>(abiertasPorEntidad, (item, key) => {
    if (key === 'entidad') return item.key;
    if (key === 'guias') return item.count;
    return null;
  });
  const abiertasOficinaOrden = useSortableTable<{ key: string; count: number }>(abiertasPorOficina, (item, key) => {
    if (key === 'oficina') return item.key;
    if (key === 'guias') return item.count;
    return null;
  });

  // Abiertas por cliente: solo tiene sentido mostrarlo cuando el corte
  // trae más de un cliente mezclado (con el nuevo filtro multi-cliente,
  // esto pasa seguido).
  const clientesDistintosAbiertas = useMemo(
    () => [...new Set(guias.map((g) => g.cliente).filter(Boolean))] as string[],
    [guias]
  );
  const hayVariosClientes = clientesDistintosAbiertas.length > 1;
  const abiertasPorCliente = useMemo(
    () => topPorCampo(guiasAbiertasLista, (g) => g.cliente, 10),
    [guiasAbiertasLista]
  );
  const abiertasPorClienteChart = useMemo(
    () => abiertasPorCliente.map(({ key, count }) => ({ name: key, total: count })),
    [abiertasPorCliente]
  );
  const abiertasClienteOrden = useSortableTable<{ key: string; count: number }>(abiertasPorCliente, (item, key) => {
    if (key === 'cliente') return item.key;
    if (key === 'guias') return item.count;
    return null;
  });

  function generarInformeLogistico() {
    // Igual que en Efectividad: abre la ventana INMEDIATAMENTE (debe ser
    // síncrono con el clic para que el navegador no la bloquee como
    // pop-up) con un mensaje de carga, y difiere el cálculo pesado del
    // informe a la siguiente tarea — así el clic responde al instante.
    const ventana = window.open('', '_blank');
    if (!ventana) {
      alert('Tu navegador bloqueó la ventana de impresión. Habilita pop-ups para este sitio.');
      return;
    }
    ventana.document.write(
      '<html><body style="font-family:Arial,sans-serif;padding:60px;color:#1E3A8A;text-align:center;"><h2>Generando Informe Logístico…</h2><p style="color:#64748B;">Esto puede tardar unos segundos si el corte tiene muchas guías.</p></body></html>'
    );
    setTimeout(() => {
      generarYEscribirInformeLogistico(ventana).catch((e) => {
        console.error('Error al generar el Informe Logístico:', e);
        ventana.document.write('<p style="color:#DC2626;font-family:Arial;padding:20px;">Ocurrió un error al generar el informe. Cierra esta ventana e intenta de nuevo.</p>');
      });
    }, 0);
  }

  async function generarYEscribirInformeLogistico(ventana: Window) {
    // Para el informe usamos un top 10 (más completo que el resumen de
    // 5 que se ve en pantalla), calculado fresco aquí mismo con las
    // mismas funciones compartidas del resto del sistema.
    const excepcionesInforme = calcularResumenExcepciones(guias, 10);
    const devolucionesInforme = calcularResumenDevoluciones(guias, 10);

    // Separar el Top de excepciones por a quién es atribuible — ver
    // categoriaExcepcion() en business-logic.ts para la clasificación
    // propuesta (revisable/ajustable).
    const excepcionesTodas = calcularResumenExcepciones(guias, 1000).porTipo;
    const excepcionesCliente = excepcionesTodas.filter((e) => categoriaExcepcion(e.key) === 'cliente').slice(0, 10);
    const excepcionesOperacion = excepcionesTodas
      .filter((e) => categoriaExcepcion(e.key) === 'operacion')
      .slice(0, 10);
    const totalExcepcionesCliente = excepcionesTodas
      .filter((e) => categoriaExcepcion(e.key) === 'cliente')
      .reduce((s, e) => s + e.count, 0);
    const totalExcepcionesOperacion = excepcionesTodas
      .filter((e) => categoriaExcepcion(e.key) === 'operacion')
      .reduce((s, e) => s + e.count, 0);

    // Temporalidad de guías abiertas: mismos rangos que ya usa el sistema
    // para las alertas de días sin movimiento (nivelAlertaPorDias), para
    // que el informe no invente un corte nuevo distinto al que ya se ve
    // en pantalla en otros módulos.
    const guiasAbiertas = guias.filter((g) => esGuiaOriginal(g) && isAbiertaPorEstado(g));
    const temporalidadAbiertas = { menos3: 0, entre4y7: 0, entre8y14: 0, mas15: 0 };
    guiasAbiertas.forEach((g) => {
      const d = g.dias_sin_movimiento;
      if (d === null || d === undefined) return;
      if (d < 3) temporalidadAbiertas.menos3++;
      else if (d <= 7) temporalidadAbiertas.entre4y7++;
      else if (d <= 14) temporalidadAbiertas.entre8y14++;
      else temporalidadAbiertas.mas15++;
    });

    // Cierre operativo: guías abiertas con 30+ días sin movimiento — el
    // corte que pidió el cliente para su "cierre operativo".
    const pendientes30Mas = guiasAbiertas.filter((g) => (g.dias_sin_movimiento ?? 0) >= 30);
    const cierre30PorOficina = topPorCampo(pendientes30Mas, (g) => g.oficina_destino, 10);

    // Efectividad por Entidad (no por oficina): el cliente pidió ver la
    // efectividad específicamente a este nivel de detalle.
    const gruposEntidad: Record<string, Guia[]> = {};
    guias.filter(esGuiaOriginal).forEach((g) => {
      const key = g.entidad_destinatario || 'SIN DATO';
      if (!gruposEntidad[key]) gruposEntidad[key] = [];
      gruposEntidad[key].push(g);
    });
    const efectividadPorEntidadInforme = Object.entries(gruposEntidad)
      .map(([key, lista]) => {
        const entregadasN = lista.filter((g) => isEntregada(g.estado_guia)).length;
        const devolucionesN = lista.filter((g) => g.es_devolucion).length;
        const abiertasN = lista.filter((g) => isAbiertaPorEstado(g)).length;
        return {
          key,
          efectividad: calcularEfectividad(entregadasN, devolucionesN, abiertasN),
          total: lista.length,
        };
      })
      .sort((a, b) => b.total - a.total)
      .slice(0, 10);

    // Resumen geográfico (versión resumida del módulo Geográfico): top
    // entidades y ciudades por volumen, para dar contexto de dónde se
    // concentra la operación sin tener que abrir ese módulo aparte.
    const guiasParaGeo = guias.filter(esGuiaOriginal);
    const topEntidadesVolumen = topPorCampo(guiasParaGeo, (g) => g.entidad_destinatario, 5);
    const topCiudades = topPorCampo(guiasParaGeo, (g) => g.ciudad_destinatario, 5);

    // Datos por entidad para los mapas de México (mismo shape que usa
    // GeoModule para colorear el mapa): total y efectividad por entidad.
    const gruposEntidadMapa: Record<string, Guia[]> = {};
    guiasParaGeo.forEach((g) => {
      const key = g.entidad_destinatario || 'SIN DATO';
      if (!gruposEntidadMapa[key]) gruposEntidadMapa[key] = [];
      gruposEntidadMapa[key].push(g);
    });
    const datosPorEntidadMapa: Record<string, { total: number; efectividad: number | null }> = {};
    Object.entries(gruposEntidadMapa).forEach(([entidad, lista]) => {
      const entregadasN = lista.filter((g) => isEntregada(g.estado_guia)).length;
      const devolucionesN = lista.filter((g) => g.es_devolucion).length;
      const abiertasN = lista.filter((g) => isAbiertaPorEstado(g)).length;
      datosPorEntidadMapa[entidad] = {
        total: lista.length,
        efectividad: calcularEfectividad(entregadasN, devolucionesN, abiertasN),
      };
    });

    // Guías abiertas por estado (Estado_Guia, ej. LISTO PARA ENTREGAR, EN
    // ALMACEN, EN RUTA...) — todas, sin tope (mismo criterio que el
    // módulo Abiertas: guías originales en tránsito).
    const abiertasPorEstadoInforme = topPorCampo(guiasAbiertas, (g) => g.estado_guia, 9999);

    // Guías abiertas por entidad — todas, sin tope.
    const abiertasPorEntidadInforme = topPorCampo(guiasAbiertas, (g) => g.entidad_destinatario, 9999);

    // Relación detallada de guías abiertas — top 50 por más días sin
    // movimiento (dias_sin_movimiento ya viene calculado desde el import,
    // ver normalizarFila() en business-logic.ts). El PDF se volvería
    // inmanejable con miles de filas, por eso el tope — totalAbiertas ya
    // trae el conteo real completo.
    const guiasAbiertasDetalle = [...guiasAbiertas]
      .sort((a, b) => (b.dias_sin_movimiento ?? 0) - (a.dias_sin_movimiento ?? 0))
      .slice(0, 50)
      .map((g) => ({
        guia: g.guia,
        cliente: g.cliente,
        entidad: g.entidad_destinatario,
        oficinaDestino: g.oficina_destino,
        estadoGuia: g.estado_guia,
        diasSinMovimiento: g.dias_sin_movimiento,
      }));

    // Relación detallada de RETORNOS abiertos — mismo criterio que el KPI
    // retornosAbiertos de arriba (devoluciones cuyo paquete de retorno
    // vinculado no ha sido entregado), pero a nivel de fila individual.
    // Se muestra el folio y los datos del RETORNO en sí (no de la
    // devolución original) — es la guía física que sigue en tránsito.
    // El criterio de pertenencia al período es el de la guía ORIGINAL
    // (devolucionesConRetornoInforme ya viene filtrada por período) — no
    // se filtra también por la fecha del retorno, ver el mismo comentario
    // en el cálculo de kpis.retornosAbiertos más arriba.
    //
    // Para ciertos clientes de volumen muy alto (UPS, MENVELO), el
    // desglose folio por folio hace el informe inmanejable — para esos
    // se muestra solo el total, como una fila de resumen aparte.
    const CLIENTES_RETORNO_SOLO_TOTAL = ['UNITED PARCEL SERVICE DE MEXICO', 'MENVELO'];
    const devolucionesConRetornoInforme = guiasOriginales.filter((g) => g.es_devolucion && g.retorno_guia);
    const retornosAbiertosCompleto = devolucionesConRetornoInforme
      .filter((g) => !retornoEstaEntregado(g, g.retorno_guia ? retornoPorGuia.get(g.retorno_guia) : undefined))
      .map((g) => {
        const retorno = g.retorno_guia ? retornoPorGuia.get(g.retorno_guia) : undefined;
        return {
          guia: g.retorno_guia || g.guia,
          // `g` es la guía ORIGINAL (la devolución): su número es el que
          // liga el retorno con la guía de la que viene.
          guiaOriginal: g.guia,
          cliente: g.cliente,
          entidad: retorno?.entidad_destinatario ?? g.entidad_destinatario,
          oficinaDestino: retorno?.oficina_destino ?? g.oficina_destino,
          estadoGuia: retorno?.estado_guia ?? g.retorno_estado,
        };
      });
    const retornosAbiertosResumenClientesGrandes = CLIENTES_RETORNO_SOLO_TOTAL.map((cliente) => ({
      cliente,
      cantidad: retornosAbiertosCompleto.filter((r) => r.cliente === cliente).length,
    })).filter((r) => r.cantidad > 0);
    // Lista COMPLETA (sin tope): si pasa de MAX_RETORNOS_EN_LISTADO el informe
    // muestra solo la cantidad y manda al anexo, que debe traerlos todos.
    const retornosAbiertosDetalle = retornosAbiertosCompleto.filter(
      (r) => !r.cliente || !CLIENTES_RETORNO_SOLO_TOTAL.includes(r.cliente)
    );

    // Conciliación de COD e Indemnizaciones — viven en tablas aparte de
    // Supabase (no vienen en el prop `guias`). Para conciliación se manda
    // la lista EXACTA de números de guía que ya cumplen los mismos
    // criterios que el resto del informe (original, entregada, cod>0) —
    // `guias` ya viene filtrada por TODOS los filtros activos de la barra
    // superior (cliente, oficina, entidad, período, día), así que no hay
    // que reimplementar cada uno por separado en SQL (eso ya causó
    // desfases: primero faltó período/día, luego faltó cliente).
    const guiasConCod = guiasOriginales.filter((g) => isEntregada(g.estado_guia) && g.cod !== null && g.cod > 0).map((g) => g.guia);

    // Una indemnización pertenece al período de la guía ORIGINAL: cuenta si
    // alguna de sus guías es una guía no-retorno del período, o el folio de
    // retorno ligado a una de ellas (aunque el retorno se documentara en
    // otro mes). NUNCA se usa la fecha en que se creó el caso, ni se cuenta
    // un retorno solo porque se documentó en este período (su original es de
    // otro mes) — ver guiasDelPeriodoParaIndemnizaciones().
    const guiasDelPeriodo = guiasDelPeriodoParaIndemnizaciones(guias);

    const [conciliacion, conciliacionDetallePendienteYDiferencia, indemnizacionesPeriodo] = await Promise.all([
      fetch('/api/conciliaciones/resumen-por-guias', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guias: guiasConCod }),
        cache: 'no-store',
      })
        .then(async (r) => {
          const j = await r.json();
          if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`);
          return j;
        })
        .then((j) =>
          j.resumen
            ? {
                codTotal: j.resumen.cod_total,
                codPagado: j.resumen.cod_pagado,
                codPendiente: j.resumen.cod_pendiente,
                guiasPagadas: j.resumen.guias_pagadas,
                guiasPendientes: j.resumen.guias_pendientes,
                pctConciliado: j.resumen.cod_total > 0 ? Math.round((j.resumen.cod_pagado / j.resumen.cod_total) * 1000) / 10 : null,
                error: null as string | null,
              }
            : null
        )
        // Se muestra el mensaje de error REAL en el informe (en vez de
        // silenciarlo) — así, si algo falla, se ve exactamente qué pasó
        // en lugar de solo "no se pudo cargar" sin más contexto.
        .catch((e) => ({
          codTotal: 0,
          codPagado: 0,
          codPendiente: 0,
          guiasPagadas: 0,
          guiasPendientes: 0,
          pctConciliado: null,
          error: e instanceof Error ? e.message : 'Error desconocido',
        })),
      // Detalle de conciliación — mismo patrón de "lista exacta de guías"
      // que el resumen; se derivan tanto pendientes como con-diferencia de
      // la MISMA respuesta (un solo fetch), filtrando aquí mismo del lado
      // de React sin duplicar ningún criterio en SQL.
      fetch('/api/conciliaciones/detalle-por-guias', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guias: guiasConCod }),
        cache: 'no-store',
      })
        .then((r) => r.json())
        .then((j) => {
          const filas: { guia: string; cliente: string | null; oficina_destino: string | null; cod: number; cod_conciliado: number | null; pagado: boolean }[] =
            j.filas || [];
          const pendientes = filas
            .filter((f) => !f.pagado)
            .map((f) => ({ guia: f.guia, cliente: f.cliente, oficinaDestino: f.oficina_destino, cod: f.cod }));
          // "Con diferencia": SÍ están en el archivo de conciliación
          // (pagado=true), pero el monto pagado (cod_conciliado) no
          // coincide con el COD que VIGIA tiene registrado para esa guía
          // — por eso "Conciliado" puede salir menor a "Total COD" aunque
          // 0 guías aparezcan como pendientes.
          const diferencia = filas
            .filter((f) => f.pagado && f.cod_conciliado !== null && Math.round((f.cod - f.cod_conciliado) * 100) !== 0)
            .map((f) => ({
              guia: f.guia,
              cliente: f.cliente,
              oficinaDestino: f.oficina_destino,
              cod: f.cod,
              codConciliado: f.cod_conciliado as number,
              diferencia: Number((f.cod - (f.cod_conciliado as number)).toFixed(2)),
            }));
          return { pendientes, diferencia };
        })
        .catch(() => ({
          pendientes: [] as InformeLogisticoData['conciliacionPendienteDetalle'],
          diferencia: [] as InformeLogisticoData['conciliacionDiferenciaDetalle'],
        })),
      fetch('/api/indemnizaciones', { cache: 'no-store' })
        .then((r) => r.json())
        .then((j) =>
          (j.indemnizaciones || [])
            .filter((ind: { guias: string[] }) => ind.guias.some((g) => guiasDelPeriodo.has(g)))
            .map((ind: { folio: string; guias: string[]; cliente: string | null; indemnizacion: number | null; estado: string; tipo_incidencia: string | null }) => ({
              folio: ind.folio,
              guias: ind.guias,
              cliente: ind.cliente,
              // Monto de la INDEMNIZACIÓN marcado en el módulo de
              // Indemnizaciones — no `importe`, que es el valor declarado
              // de la guía (mercancía), un dato distinto.
              indemnizacion: ind.indemnizacion,
              estado: ind.estado,
              tipoIncidencia: ind.tipo_incidencia,
            }))
        )
        .catch(() => [] as InformeLogisticoData['indemnizacionesPeriodo']),
    ]);

    const clientesDistintos = [...new Set(guias.map((g) => g.cliente).filter(Boolean))] as string[];
    const cliente =
      clientesDistintos.length === 1
        ? clientesDistintos[0]
        : clientesDistintos.length > 1
          ? `Varios clientes (${clientesDistintos.length})`
          : 'Sin cliente';

    const mesesDoc = guias
      .map((g) => g.f_documentacion)
      .filter((f): f is string => !!f)
      .sort();
    const periodoTexto = mesesDoc.length
      ? (() => {
          const min = mesesDoc[0].slice(0, 7);
          const max = mesesDoc[mesesDoc.length - 1].slice(0, 7);
          return min === max ? formatearPeriodo(min) : `${formatearPeriodo(min)} – ${formatearPeriodo(max)}`;
        })()
      : 'Periodo no disponible';

    exportInformeLogisticoPDF({
      cliente,
      periodoTexto,
      kpis: {
        totalProcesadas: kpis.totalOriginales,
        entregadas: kpis.entregadas,
        devoluciones: kpis.devoluciones,
        abiertas: kpis.abiertas,
        canceladas: kpis.canceladas,
        efectividad: kpis.efectividad,
        tiempoPromedioEntregaDias: kpis.tiempoEntrega.promedioDias,
        retornosAbiertos: kpis.retornosAbiertos,
      },
      topExcepciones: excepcionesInforme.porTipo,
      totalConExcepcion: excepcionesInforme.total,
      topOficinas: topOficinas.map(([key, count]) => ({ key, count })),
      totalGuias: guias.length,
      topDevolucionesPorOficina: devolucionesInforme.porOficina,
      topDevolucionesPorMotivo: devolucionesInforme.porMotivo,
      totalDevoluciones: devolucionesInforme.total,
      temporalidadAbiertas,
      totalAbiertas: guiasAbiertas.length,
      pendientes30Mas: pendientes30Mas.length,
      cierre30PorOficina,
      efectividadPorEntidad: efectividadPorEntidadInforme,
      topEntidadesVolumen,
      topCiudades,
      datosPorEntidadMapa,
      abiertasPorEstado: abiertasPorEstadoInforme,
      abiertasPorEntidad: abiertasPorEntidadInforme,
      excepcionesCliente,
      totalExcepcionesCliente,
      excepcionesOperacion,
      totalExcepcionesOperacion,
      temporalidadPorEntidad,
      temporalidadPorCliente: temporalidadPorCampo(guias, 'cliente'),
      temporalidadGeneral: resumenTemporalidad,
      topCiudadesDiasEntrega: topCiudadesPorDiasEntrega(guias, 5),
      topCodigosPostalesDiasEntrega: topCodigosPostalesPorDiasEntrega(guias, 10),
      topCiudadesRechazosCliente: topCiudadesPorRechazosCliente(guias, 5),
      conciliacion,
      conciliacionPendienteDetalle: conciliacionDetallePendienteYDiferencia.pendientes,
      conciliacionDiferenciaDetalle: conciliacionDetallePendienteYDiferencia.diferencia,
      guiasAbiertasDetalle,
      retornosAbiertosDetalle,
      // Relación COMPLETA (incluye UPS/MENVELO, que en el cuerpo van solo como
      // total): es la que se imprime en el anexo.
      retornosAbiertosAnexo: retornosAbiertosCompleto,
      retornosAbiertosResumenClientesGrandes,
      indemnizacionesPeriodo,
    }, ventana);
  }

  return (
    <div className="p-5 space-y-5">
      <div className="flex justify-end">
        <button
          onClick={generarInformeLogistico}
          className="text-[12px] font-semibold text-white bg-[var(--vg-blue)] rounded-md px-3 py-1.5 hover:opacity-90"
        >
          📄 Generar Informe Logístico
        </button>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-12 gap-3">
        <KpiCard
          title="Guías Procesadas"
          value={kpis.totalOriginales.toLocaleString('es-MX')}
          subtitle="Entregadas + devoluciones + abiertas (no incluye predoc, documentadas, canceladas ni retornos) — métrica principal de volumen"
          accentColor="#0F172A"
        />
        <KpiCard
          title="Entregadas"
          value={kpis.entregadas.toLocaleString('es-MX')}
          subtitle="Efectivas (no incluye retornos)"
          accentColor="#0B9B67"
        />
        <KpiCard
          title="Devoluciones"
          value={kpis.devoluciones.toLocaleString('es-MX')}
          subtitle="Guías marcadas DEVOLUCION"
          accentColor="#DC2626"
        />
        <KpiCard
          title="Guías de Retorno"
          value={kpis.totalGuiasRetorno.toLocaleString('es-MX')}
          subtitle={`Referenciadas por devolución · Entregados: ${kpis.guiasRetornoEntregadas} · Abiertos: ${kpis.retornosAbiertos}`}
          accentColor="#7C3AED"
        />
        <KpiCard
          title="Posible Retorno (otro periodo)"
          value={kpis.totalPosibleRetornoOtroPeriodo.toLocaleString('es-MX')}
          subtitle={`Mismo cliente=destinatario, sin vínculo en este corte · Entregados: ${kpis.posibleRetornoEntregados}`}
          accentColor="#B45309"
        />
        <KpiCard
          title="Abiertas"
          value={kpis.abiertas.toLocaleString('es-MX')}
          subtitle="Guías procesadas en proceso (no incluye retornos)"
          accentColor="#EA7C1A"
        />
        <KpiCard
          title="Retornos Abiertos"
          value={kpis.retornosAbiertos.toLocaleString('es-MX')}
          subtitle="Devoluciones cuyo paquete de retorno aún no llega"
          accentColor="#9333EA"
        />
        <KpiCard
          title="Efectividad"
          value={kpis.efectividad !== null ? `${kpis.efectividad}%` : '—'}
          subtitle="Ent. / (Ent.+Dev.+Ab.)"
          accentColor={colorEfectividad(kpis.efectividad)}
        />
        <KpiCard
          title="Pre-Documentadas"
          value={kpis.predoc.toLocaleString('es-MX')}
          subtitle="Fuera de indicadores"
          accentColor="#14532D"
        />
        <KpiCard
          title="Documentadas"
          value={kpis.documentadas.toLocaleString('es-MX')}
          subtitle="Fuera de indicadores (aún no inicia movimiento)"
          accentColor="#0891B2"
        />
        <KpiCard
          title="Canceladas"
          value={kpis.canceladas.toLocaleString('es-MX')}
          subtitle="Fuera de indicadores"
          accentColor="#64748B"
        />
      </div>

      <div>
        <div className="font-bold text-[13px] mb-2">Temporalidad (sobre Guías Procesadas)</div>
        <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
          <KpiCard
            title="Documentación → Plataforma"
            value={resumenTemporalidad?.docPlataforma != null ? `${resumenTemporalidad.docPlataforma}d` : '—'}
            subtitle={`Promedio · ${(resumenTemporalidad?.nDocPlataforma ?? 0).toLocaleString('es-MX')} guía(s) con dato`}
            accentColor="#1E3A8A"
          />
          <KpiCard
            title="Plataforma → Primera Ruta"
            value={resumenTemporalidad?.plataformaRuta != null ? `${resumenTemporalidad.plataformaRuta}d` : '—'}
            subtitle={`Promedio · ${(resumenTemporalidad?.nPlataformaRuta ?? 0).toLocaleString('es-MX')} guía(s) con dato`}
            accentColor="#0B9B67"
          />
          <KpiCard
            title="Recibido Oficina → Primera Ruta"
            value={resumenTemporalidad?.recibofRuta != null ? `${resumenTemporalidad.recibofRuta}d` : '—'}
            subtitle={`Promedio · ${(resumenTemporalidad?.nRecibofRuta ?? 0).toLocaleString('es-MX')} guía(s) con dato`}
            accentColor="#B45309"
          />
          <KpiCard
            title="Plataforma → Confirmación"
            value={resumenTemporalidad?.plataformaConfirmacion != null ? `${resumenTemporalidad.plataformaConfirmacion}d` : '—'}
            subtitle={`Promedio · Entregadas/Devoluciones: F_Confirmación · Abiertas: hoy · ${(resumenTemporalidad?.nPlataformaConfirmacion ?? 0).toLocaleString('es-MX')} guía(s) con dato`}
            accentColor="#7C3AED"
          />
          <KpiCard
            title="Recibido Oficina → Confirmación"
            value={resumenTemporalidad?.recibofConfirmacion != null ? `${resumenTemporalidad.recibofConfirmacion}d` : '—'}
            subtitle={`Promedio · Entregadas/Devoluciones: F_Confirmación · Abiertas: hoy · ${(resumenTemporalidad?.nRecibofConfirmacion ?? 0).toLocaleString('es-MX')} guía(s) con dato`}
            accentColor="#B45309"
          />
          <KpiCard
            title="Promedio Vida (Plataf. → Entrega/Retorno)"
            value={resumenTemporalidad?.promedioVidaDias != null ? `${resumenTemporalidad.promedioVidaDias}d` : '—'}
            subtitle={`Entregadas: F_Confirmación · Devoluciones: entrega del retorno · Abiertas: hoy`}
            accentColor="#0891B2"
          />
        </div>
      </div>

      <div className="bg-white rounded-lg border border-[var(--vg-border)] p-4">
        <div className="flex items-center justify-between flex-wrap gap-2 mb-1">
          <div className="font-bold text-[13px]">Semáforo: Vida de la Guía (Plataforma → Entrega o Retorno)</div>
          <div className="text-[18px] font-extrabold" style={{ color: resumenTemporalidad?.pctVerde != null ? colorEfectividad(resumenTemporalidad.pctVerde) : '#9CA3AF' }}>
            {resumenTemporalidad?.pctVerde != null ? `${resumenTemporalidad.pctVerde}%` : '—'} <span className="text-[11px] font-semibold text-[var(--vg-text2)]">dentro de 15 días</span>
          </div>
        </div>
        <div className="text-[11px] text-[var(--vg-text2)] mb-3">
          Máximo aceptado: 15 días · Entregadas: Plataforma vs F_Confirmación · Devoluciones: Plataforma vs entrega del RETORNO · Abiertas (incl. retornos abiertos): Plataforma vs HOY
        </div>

        {resumenTemporalidad && resumenTemporalidad.verde + resumenTemporalidad.rojo > 0 && (
          <div className="w-full h-3 rounded-full overflow-hidden flex mb-3">
            <div className="h-full bg-[#0B9B67]" style={{ width: `${(resumenTemporalidad.verde / (resumenTemporalidad.verde + resumenTemporalidad.rojo)) * 100}%` }} />
            <div className="h-full bg-[#DC2626]" style={{ width: `${(resumenTemporalidad.rojo / (resumenTemporalidad.verde + resumenTemporalidad.rojo)) * 100}%` }} />
          </div>
        )}

        <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
          <div className="border border-[var(--vg-border)] rounded-md px-3 py-2">
            <div className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#0B9B67]" />
              <span className="text-[10.5px] font-bold text-[var(--vg-text2)]">Dentro de tiempo (≤15d)</span>
            </div>
            <div className="text-[18px] font-extrabold text-[#0B9B67]">{(resumenTemporalidad?.verde ?? 0).toLocaleString('es-MX')}</div>
          </div>
          <div className="border border-[var(--vg-border)] rounded-md px-3 py-2">
            <div className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#DC2626]" />
              <span className="text-[10.5px] font-bold text-[var(--vg-text2)]">Fuera de tiempo (&gt;15d)</span>
            </div>
            <div className="text-[18px] font-extrabold text-[#DC2626]">{(resumenTemporalidad?.rojo ?? 0).toLocaleString('es-MX')}</div>
          </div>
          <div className="border border-[var(--vg-border)] rounded-md px-3 py-2">
            <div className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#9CA3AF]" />
              <span className="text-[10.5px] font-bold text-[var(--vg-text2)]">Sin dato para clasificar</span>
            </div>
            <div className="text-[18px] font-extrabold text-[#6B7280]">{(resumenTemporalidad?.sinDato ?? 0).toLocaleString('es-MX')}</div>
          </div>
        </div>
      </div>

      <div className="bg-white rounded-lg border border-[var(--vg-border)] px-4 py-2.5 text-[11.5px] text-[var(--vg-text2)] flex flex-wrap gap-x-6 gap-y-1">
        <span>
          <strong className="text-[var(--vg-text)]">Cuadre (Guías Procesadas):</strong> {kpis.entregadas.toLocaleString('es-MX')}{' '}
          entregadas + {kpis.devoluciones.toLocaleString('es-MX')} devoluciones + {kpis.abiertas.toLocaleString('es-MX')}{' '}
          abiertas = {kpis.totalOriginales.toLocaleString('es-MX')}
          {' '}(predoc, documentadas y canceladas se cuentan aparte, no forman parte de este total)
        </span>
        <span>
          <strong className="text-[var(--vg-text)]">Efectividad:</strong> {kpis.entregadas.toLocaleString('es-MX')} entregadas /
          ({kpis.entregadas.toLocaleString('es-MX')} + {kpis.devoluciones.toLocaleString('es-MX')} devoluciones +{' '}
          {kpis.abiertas.toLocaleString('es-MX')} abiertas) · Retornos abiertos ({kpis.retornosAbiertos.toLocaleString('es-MX')}) se muestran aparte, sin afectar este %
        </span>
        <span>
          <strong className="text-[var(--vg-text)]">Total sin duplicadas:</strong> {kpis.totalOriginales.toLocaleString('es-MX')}{' '}
          procesadas + {kpis.totalPosibleRetornoOtroPeriodo.toLocaleString('es-MX')} posible retorno otro periodo +{' '}
          {kpis.predoc.toLocaleString('es-MX')} predoc + {kpis.documentadas.toLocaleString('es-MX')} documentadas +{' '}
          {kpis.canceladas.toLocaleString('es-MX')} canceladas = {kpis.totalSinDuplicadas.toLocaleString('es-MX')}
        </span>
        <span>
          <strong className="text-[var(--vg-text)]">Filas en el archivo:</strong> {kpis.totalSinDuplicadas.toLocaleString('es-MX')}{' '}
          + {kpis.guiasRetornoConFilaPropia.toLocaleString('es-MX')} retorno (fila propia, duplicada) ={' '}
          {kpis.totalFilas.toLocaleString('es-MX')} filas
        </span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <TopListPanel
          title="Resumen de Excepciones — Top 5 por Tipo"
          subtitle="Agrupa cadenas (AUSENCIA, AUSENCIA 2, AUSENCIA 3 = una sola categoría)"
          items={resumenExcepciones.porTipo}
          total={resumenExcepciones.total}
          accentColor="#7C3AED"
        />
        <TopListPanel
          title="Resumen de Devoluciones — Top 5 por Oficina Destino"
          items={resumenDevoluciones.porOficina}
          total={resumenDevoluciones.total}
          accentColor="#DC2626"
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white rounded-lg border border-[var(--vg-border)] p-4">
          <div className="font-bold text-[12.5px] mb-3">Estados de Guías (sin pre-doc., documentada ni retornos)</div>
          <ResponsiveContainer width="100%" height={300}>
            <PieChart>
              <Pie
                data={estadosChartData}
                dataKey="value"
                nameKey="name"
                cx="38%"
                cy="50%"
                outerRadius={85}
                labelLine={false}
                label={({ percent }) => `${((percent ?? 0) * 100).toFixed(1)}%`}
              >
                {estadosChartData.map((entry, i) => (
                  <Cell key={i} fill={entry.color} />
                ))}
              </Pie>
              <Tooltip
                formatter={(value, name) => {
                  const v = typeof value === 'number' ? value : Number(value) || 0;
                  const pct = totalEstadosBase ? ((v / totalEstadosBase) * 100).toFixed(1) : '0.0';
                  return [`${v.toLocaleString('es-MX')} (${pct}%)`, name];
                }}
              />
              <Legend
                layout="vertical"
                align="right"
                verticalAlign="middle"
                wrapperStyle={{ fontSize: 11, lineHeight: '20px' }}
                formatter={(value: string) => {
                  const item = estadosChartData.find((e) => e.name === value);
                  const pct = item && totalEstadosBase ? ((item.value / totalEstadosBase) * 100).toFixed(1) : '0.0';
                  return `${value} (${pct}%)`;
                }}
              />
            </PieChart>
          </ResponsiveContainer>
        </div>

        <div className="bg-white rounded-lg border border-[var(--vg-border)] p-4">
          <div className="font-bold text-[12.5px] mb-3">Top 10 Oficinas por Volumen</div>
          <ResponsiveContainer width="100%" height={300}>
            <BarChart data={oficinasChartData} layout="vertical" margin={{ left: 10, right: 20, top: 5, bottom: 5 }}>
              <CartesianGrid strokeDasharray="3 3" horizontal={false} />
              <XAxis type="number" fontSize={11} />
              <YAxis type="category" dataKey="name" width={115} fontSize={10} />
              <Tooltip />
              <Bar dataKey="total" fill="#1E3A8A" radius={[0, 4, 4, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>

        <div className="bg-white rounded-lg border border-[var(--vg-border)] p-4 lg:col-span-2">
          <div className="font-bold text-[12.5px] mb-3">Top 12 Excepciones más Frecuentes</div>
          <ResponsiveContainer width="100%" height={320}>
            <BarChart data={topExcepciones} margin={{ bottom: 90, left: 10, right: 20, top: 5 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="name" angle={-40} textAnchor="end" interval={0} fontSize={10} height={110} />
              <YAxis fontSize={11} />
              <Tooltip />
              <Bar dataKey="total" radius={[4, 4, 0, 0]}>
                {topExcepciones.map((_, i) => (
                  <Cell key={i} fill={PALETTE[i % PALETTE.length]} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {hayVariosClientes && (
        <div className="bg-white rounded-lg border border-[var(--vg-border)] p-4">
          <div className="font-bold text-[12.5px] mb-0.5">Guías Abiertas por Cliente</div>
          <div className="text-[11px] text-[var(--vg-text2)] mb-3">
            Este corte trae {clientesDistintosAbiertas.length} clientes distintos
          </div>
          <ResponsiveContainer width="100%" height={280}>
            <BarChart data={abiertasPorClienteChart} layout="vertical" margin={{ left: 10, right: 20, top: 5, bottom: 5 }}>
              <CartesianGrid strokeDasharray="3 3" horizontal={false} />
              <XAxis type="number" fontSize={11} />
              <YAxis type="category" dataKey="name" width={130} fontSize={10} />
              <Tooltip />
              <Bar dataKey="total" fill="#0891B2" radius={[0, 4, 4, 0]} />
            </BarChart>
          </ResponsiveContainer>
          <div className="overflow-x-auto vg-scroll mt-3">
            <table className="vg-table">
              <thead>
                <tr>
                  <SortableTh label="Cliente" sortKey="cliente" currentKey={abiertasClienteOrden.sortKey} currentDir={abiertasClienteOrden.sortDir} onSort={abiertasClienteOrden.requestSort} />
                  <SortableTh label="Guías Abiertas" sortKey="guias" currentKey={abiertasClienteOrden.sortKey} currentDir={abiertasClienteOrden.sortDir} onSort={abiertasClienteOrden.requestSort} />
                </tr>
              </thead>
              <tbody>
                {abiertasClienteOrden.sorted.map(({ key, count }) => (
                  <tr key={key}>
                    <td className="font-medium">{key}</td>
                    <td>{count.toLocaleString('es-MX')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white rounded-lg border border-[var(--vg-border)] p-4">
          <div className="font-bold text-[12.5px] mb-3">Guías Abiertas por Entidad</div>
          <ResponsiveContainer width="100%" height={280}>
            <BarChart data={abiertasPorEntidadChart} layout="vertical" margin={{ left: 10, right: 20, top: 5, bottom: 5 }}>
              <CartesianGrid strokeDasharray="3 3" horizontal={false} />
              <XAxis type="number" fontSize={11} />
              <YAxis type="category" dataKey="name" width={115} fontSize={10} />
              <Tooltip />
              <Bar dataKey="total" fill="#EA7C1A" radius={[0, 4, 4, 0]} />
            </BarChart>
          </ResponsiveContainer>
          <div className="overflow-x-auto vg-scroll mt-3">
            <table className="vg-table">
              <thead>
                <tr>
                  <SortableTh label="Entidad" sortKey="entidad" currentKey={abiertasEntidadOrden.sortKey} currentDir={abiertasEntidadOrden.sortDir} onSort={abiertasEntidadOrden.requestSort} />
                  <SortableTh label="Guías Abiertas" sortKey="guias" currentKey={abiertasEntidadOrden.sortKey} currentDir={abiertasEntidadOrden.sortDir} onSort={abiertasEntidadOrden.requestSort} />
                </tr>
              </thead>
              <tbody>
                {abiertasEntidadOrden.sorted.map(({ key, count }) => (
                  <tr key={key}>
                    <td className="font-medium">{key}</td>
                    <td>{count.toLocaleString('es-MX')}</td>
                  </tr>
                ))}
                {!abiertasPorEntidad.length && (
                  <tr>
                    <td colSpan={2} className="text-center text-[var(--vg-text3)] py-4">
                      Sin guías abiertas en este corte
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="bg-white rounded-lg border border-[var(--vg-border)] p-4">
          <div className="font-bold text-[12.5px] mb-3">Guías Abiertas por Oficina</div>
          <ResponsiveContainer width="100%" height={280}>
            <BarChart data={abiertasPorOficinaChart} layout="vertical" margin={{ left: 10, right: 20, top: 5, bottom: 5 }}>
              <CartesianGrid strokeDasharray="3 3" horizontal={false} />
              <XAxis type="number" fontSize={11} />
              <YAxis type="category" dataKey="name" width={115} fontSize={10} />
              <Tooltip />
              <Bar dataKey="total" fill="#7C3AED" radius={[0, 4, 4, 0]} />
            </BarChart>
          </ResponsiveContainer>
          <div className="overflow-x-auto vg-scroll mt-3">
            <table className="vg-table">
              <thead>
                <tr>
                  <SortableTh label="Oficina" sortKey="oficina" currentKey={abiertasOficinaOrden.sortKey} currentDir={abiertasOficinaOrden.sortDir} onSort={abiertasOficinaOrden.requestSort} />
                  <SortableTh label="Guías Abiertas" sortKey="guias" currentKey={abiertasOficinaOrden.sortKey} currentDir={abiertasOficinaOrden.sortDir} onSort={abiertasOficinaOrden.requestSort} />
                </tr>
              </thead>
              <tbody>
                {abiertasOficinaOrden.sorted.map(({ key, count }) => (
                  <tr key={key}>
                    <td className="font-medium">{key}</td>
                    <td>{count.toLocaleString('es-MX')}</td>
                  </tr>
                ))}
                {!abiertasPorOficina.length && (
                  <tr>
                    <td colSpan={2} className="text-center text-[var(--vg-text3)] py-4">
                      Sin guías abiertas en este corte
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white rounded-lg border border-[var(--vg-border)] overflow-hidden">
          <div className="px-4 py-2.5 font-bold text-[12.5px] border-b border-[var(--vg-border)]">
            Estados de Guías (sin pre-doc., documentada ni retornos)
          </div>
          <table className="vg-table">
            <thead>
              <tr>
                <SortableTh label="Estado" sortKey="estado" currentKey={estadosOrden.sortKey} currentDir={estadosOrden.sortDir} onSort={estadosOrden.requestSort} />
                <SortableTh label="Guías" sortKey="guias" currentKey={estadosOrden.sortKey} currentDir={estadosOrden.sortDir} onSort={estadosOrden.requestSort} />
                <SortableTh label="%" sortKey="pct" currentKey={estadosOrden.sortKey} currentDir={estadosOrden.sortDir} onSort={estadosOrden.requestSort} />
              </tr>
            </thead>
            <tbody>
              {estadosOrden.sorted.map(([estado, n]) => (
                <tr key={estado}>
                  <td className="font-medium">{estado}</td>
                  <td>{n.toLocaleString('es-MX')}</td>
                  <td>{((n / (totalEstadosBase || 1)) * 100).toFixed(1)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="bg-white rounded-lg border border-[var(--vg-border)] overflow-hidden">
          <div className="px-4 py-2.5 font-bold text-[12.5px] border-b border-[var(--vg-border)]">
            Top 10 Oficinas por Volumen
          </div>
          <table className="vg-table">
            <thead>
              <tr>
                <SortableTh label="Oficina" sortKey="oficina" currentKey={topOficinasOrden.sortKey} currentDir={topOficinasOrden.sortDir} onSort={topOficinasOrden.requestSort} />
                <SortableTh label="Guías" sortKey="guias" currentKey={topOficinasOrden.sortKey} currentDir={topOficinasOrden.sortDir} onSort={topOficinasOrden.requestSort} />
              </tr>
            </thead>
            <tbody>
              {topOficinasOrden.sorted.map(([oficina, n]) => (
                <tr key={oficina}>
                  <td className="font-medium">{oficina}</td>
                  <td>{n.toLocaleString('es-MX')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
