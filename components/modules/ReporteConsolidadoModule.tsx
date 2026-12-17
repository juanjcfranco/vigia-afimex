'use client';

import { Guia, AlertaGuiaEvento } from '@/lib/types';
import {
  isEntregada,
  isCancelada,
  isAbiertaPorEstado,
  esGuiaOriginal,
  esRetornoAmplio,
  esRetornoAbiertoPorEstado,
  calcularEfectividad,
  obtenerRegion,
  regionDeReporte,
  obtenerCiclo,
  ORDEN_CICLOS,
  temporalidadPorCampo,
  tendenciaMensualPorCampo,
  efectividadTemporalidadPorRegionOficina,
  efectividadYTemporalidadPorCampo,
  calcularResumenExcepciones,
  calcularResumenDevoluciones,
  formatearPeriodo,
  accionEfectiva,
  diasEntreFechas,
  retornoEstaEntregado,
  calcularEtiquetaSeguimiento,
  calcularSemaforoGuia,
  diasRecibidoOficinaHastaResolucion,
  agruparPorRegionOficinaEstado,
} from '@/lib/business-logic';
import { exportReporteConsolidadoPDF, exportReporteSimplificadoPDF, exportToExcel, ResumenAbiertasPorEstado, ResumenPareto, FilaDiasEntrega } from '@/lib/export';

// Regla 80/20: dado un conjunto de {clave, valor}, devuelve las claves
// que ORDENADAS de mayor a menor van acumulando hasta llegar al 80% del
// total — útil para ver si el volumen (o los problemas) están repartidos
// parejo entre muchas oficinas, o concentrados en pocas.
function calcularPareto(items: Array<{ key: string; valor: number }>, umbral = 0.8): ResumenPareto {
  const totalItems = items.filter((i) => i.valor > 0).length;
  const total = items.reduce((s, i) => s + i.valor, 0);
  if (total <= 0 || totalItems === 0) return { filas: [], totalOficinas: totalItems, pctOficinas: 0 };

  const ordenado = [...items].filter((i) => i.valor > 0).sort((a, b) => b.valor - a.valor);
  let acumulado = 0;
  const filas: { oficina: string; valor: number; pctDelTotal: number; pctAcumulado: number }[] = [];
  for (const it of ordenado) {
    if (acumulado / total >= umbral) break;
    acumulado += it.valor;
    filas.push({
      oficina: it.key,
      valor: it.valor,
      pctDelTotal: Number(((it.valor / total) * 100).toFixed(1)),
      pctAcumulado: Number(((acumulado / total) * 100).toFixed(1)),
    });
  }
  // Si por redondeo no se agregó ninguna (no debería pasar con datos > 0),
  // garantiza al menos la primera.
  if (!filas.length && ordenado.length) {
    const it = ordenado[0];
    filas.push({ oficina: it.key, valor: it.valor, pctDelTotal: Number(((it.valor / total) * 100).toFixed(1)), pctAcumulado: Number(((it.valor / total) * 100).toFixed(1)) });
  }
  return {
    filas,
    totalOficinas: totalItems,
    pctOficinas: Number(((filas.length / totalItems) * 100).toFixed(1)),
  };
}

// Agrupa una lista de guías en la estructura pivotada Región → Oficina
// (filas) × Estado (columnas) — usado para las 2 tablas resumen del PDF
// (Guías Abiertas y Retornos Abiertos). Vive en business-logic.ts
// (agruparPorRegionOficinaEstado) para que el módulo Abiertas también
// pueda reusarla — aquí solo queda el import de arriba.

export default function ReporteConsolidadoModule({
  guias,
  guiasTendencias,
}: {
  guias: Guia[];
  // Para las tendencias mensuales: respeta Cliente/Oficina/Entidad pero
  // NO Periodo/Día — igual que en EfectividadModule — para que las
  // gráficas de tendencia sigan mostrando la comparación entre meses
  // aunque el filtro global esté acotado a un mes específico (si no,
  // solo habría 1 punto y el gráfico no se dibuja).
  guiasTendencias?: Guia[];
}) {
  const guiasBaseTendencias = guiasTendencias ?? guias;

  function generarReporte() {
    // Abre la ventana INMEDIATAMENTE (debe ser síncrono con el clic para
    // que el navegador no la bloquee como pop-up) con un mensaje de
    // carga, y difiere el cálculo pesado a la siguiente tarea.
    const ventana = window.open('', '_blank');
    if (!ventana) {
      alert('Tu navegador bloqueó la ventana de impresión. Habilita pop-ups para este sitio.');
      return;
    }
    ventana.document.write(
      '<html><body style="font-family:Arial,sans-serif;padding:60px;color:#1E3A8A;text-align:center;"><h2>Generando Reporte Ejecutivo Consolidado…</h2><p style="color:#64748B;">Junta varias secciones — puede tardar unos segundos.</p></body></html>'
    );
    setTimeout(() => generarYEscribirReporte(ventana), 0);
  }

  // Reporte simplificado (1 página) — pensado para dirección: solo KPIs
  // principales + resumen de issues (guías críticas, pendientes de
  // cierre, top excepciones/devoluciones), sin los desgloses detallados
  // por región/oficina/cliente que sí trae el Reporte Ejecutivo Consolidado.
  function generarReporteSimplificado() {
    const ventana = window.open('', '_blank');
    if (!ventana) {
      alert('Tu navegador bloqueó la ventana de impresión. Habilita pop-ups para este sitio.');
      return;
    }
    ventana.document.write(
      '<html><body style="font-family:Arial,sans-serif;padding:60px;color:#1E3A8A;text-align:center;"><h2>Generando Resumen Ejecutivo…</h2></body></html>'
    );
    setTimeout(() => generarYEscribirReporteSimplificado(ventana), 0);
  }

  function generarYEscribirReporteSimplificado(ventana: Window) {
    const clientesDistintos = [...new Set(guias.map((g) => g.cliente).filter(Boolean))] as string[];
    const clienteTexto =
      clientesDistintos.length === 1
        ? clientesDistintos[0]
        : clientesDistintos.length > 1
          ? `Varios clientes (${clientesDistintos.length})`
          : 'Sin cliente';

    const mesesDoc = guias
      .map((g) => g.f_documentacion)
      .filter((f): f is string => !!f)
      .sort();
    const periodoTexto =
      mesesDoc.length > 0
        ? (() => {
            const primero = mesesDoc[0].slice(0, 7);
            const ultimo = mesesDoc[mesesDoc.length - 1].slice(0, 7);
            return primero === ultimo ? formatearPeriodo(primero) : `${formatearPeriodo(primero)} — ${formatearPeriodo(ultimo)}`;
          })()
        : 'Sin fecha';

    const guiasOriginales = guias.filter(esGuiaOriginal);
    const entregadas = guiasOriginales.filter((g) => isEntregada(g.estado_guia)).length;
    const devoluciones = guiasOriginales.filter((g) => g.es_devolucion).length;
    const abiertasLista = guiasOriginales.filter((g) => isAbiertaPorEstado(g));
    const abiertas = abiertasLista.length;
    const efectividad = calcularEfectividad(entregadas, devoluciones, abiertas);
    // Efectividad agregada de TODAS las oficinas juntas (excluye
    // Concesionarios y Virtual) y de TODOS los concesionarios juntos —
    // un solo número por grupo, sin desglosar cada plaza, para tener un
    // punto de referencia rápido al lado de la efectividad general.
    const guiasOriginalesOficinas = guiasOriginales.filter((g) => {
      const region = regionDeReporte(g.oficina_destino);
      return region !== 'CONCESIONARIOS' && region !== 'VIRTUAL';
    });
    const guiasOriginalesConcesionarios = guiasOriginales.filter((g) => regionDeReporte(g.oficina_destino) === 'CONCESIONARIOS');
    const efectividadOficinas = calcularEfectividad(
      guiasOriginalesOficinas.filter((g) => isEntregada(g.estado_guia)).length,
      guiasOriginalesOficinas.filter((g) => g.es_devolucion).length,
      guiasOriginalesOficinas.filter((g) => isAbiertaPorEstado(g)).length
    );
    const efectividadConcesionarios = calcularEfectividad(
      guiasOriginalesConcesionarios.filter((g) => isEntregada(g.estado_guia)).length,
      guiasOriginalesConcesionarios.filter((g) => g.es_devolucion).length,
      guiasOriginalesConcesionarios.filter((g) => isAbiertaPorEstado(g)).length
    );
    const temporalidadGeneral = temporalidadPorCampo(guias, () => 'TOTAL')[0] ?? null;

    const pendientes30Mas = abiertasLista.filter((g) => (g.dias_sin_movimiento ?? 0) >= 30).length;
    const devolucionesConRetorno = guiasOriginales.filter((g) => g.es_devolucion && g.retorno_guia);
    const retornoPorGuia = new Map<string, Guia>();
    guias.forEach((g) => {
      if (g.es_retorno && g.guia) retornoPorGuia.set(g.guia, g);
    });
    const retornosAbiertos = devolucionesConRetorno.filter(
      (g) => !retornoEstaEntregado(g, g.retorno_guia ? retornoPorGuia.get(g.retorno_guia) : undefined)
    ).length;

    // ============================================================
    // Oficinas que requieren atención: ranking por score = volumen ×
    // (100-efectividad) — prioriza las que más pesan Y tienen peor
    // efectividad a la vez, sin depender de un umbral fijo que podía
    // dejar la tabla con menos de 5 filas si ninguna oficina calificaba
    // exactamente. Mínimo garantizado: hasta 8, o todas las que haya.
    const porOficina = efectividadYTemporalidadPorCampo(guias, 'oficina_destino');
    const VOLUMEN_MINIMO_SCORE = 10; // filtra solo oficinas con muestra mínima razonable
    function tomarPorScore(lista: typeof porOficina, minimo = 5, maximo = 8) {
      return lista
        .filter((o) => o.total >= VOLUMEN_MINIMO_SCORE && o.efectividad !== null)
        .map((o) => ({ ...o, score: o.total * (100 - (o.efectividad ?? 100)) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, Math.max(minimo, maximo))
        .map((o) => ({ oficina: o.key, total: o.total, efectividad: o.efectividad }));
    }
    // "Oficinas" excluye explícitamente Concesionarios y Virtual — esas
    // se muestran en su propia tabla aparte (mismo criterio de score),
    // para no repetir la misma oficina en ambas listas.
    const porOficinaPropia = porOficina.filter((o) => {
      const region = regionDeReporte(o.key);
      return region !== 'CONCESIONARIOS' && region !== 'VIRTUAL';
    });
    const oficinasAtencion = tomarPorScore(porOficinaPropia, 5, 5);

    // Igual, pero acotado a la Región CONCESIONARIOS específicamente.
    const porOficinaConcesionarios = porOficina.filter((o) => regionDeReporte(o.key) === 'CONCESIONARIOS');
    const concesionariosAtencion = tomarPorScore(porOficinaConcesionarios, 5, 5);

    // ============================================================
    // Oficinas críticas por guías abiertas: cuántas de sus abiertas
    // están en seguimiento crítico (Rojo, 5+ días sin movimiento).
    // ============================================================
    const acumOficina: Record<string, { abiertas: number; criticas: number; sumaDias: number }> = {};
    abiertasLista.forEach((g) => {
      // Excluye Concesionarios y Virtual — mismo criterio que "Oficinas
      // que Requieren Atención": esta tabla es solo de oficinas propias.
      const region = regionDeReporte(g.oficina_destino);
      if (region === 'CONCESIONARIOS' || region === 'VIRTUAL') return;
      const of = g.oficina_destino || 'SIN OFICINA';
      if (!acumOficina[of]) acumOficina[of] = { abiertas: 0, criticas: 0, sumaDias: 0 };
      acumOficina[of].abiertas += 1;
      acumOficina[of].sumaDias += g.dias_sin_movimiento ?? 0;
      if (calcularSemaforoGuia(g.dias_sin_movimiento).nivel === 'ROJO') acumOficina[of].criticas += 1;
    });
    const oficinasCriticas = Object.entries(acumOficina)
      .map(([oficina, d]) => ({
        oficina,
        abiertas: d.abiertas,
        criticas: d.criticas,
        promedioDias: d.abiertas ? Number((d.sumaDias / d.abiertas).toFixed(1)) : null,
      }))
      .filter((o) => o.criticas > 0)
      .sort((a, b) => b.criticas - a.criticas)
      .slice(0, 5);

    // Igual, pero acotado a la Región CONCESIONARIOS específicamente.
    const acumConcesionario: Record<string, { abiertas: number; criticas: number; sumaDias: number }> = {};
    abiertasLista.forEach((g) => {
      if (regionDeReporte(g.oficina_destino) !== 'CONCESIONARIOS') return;
      const of = g.oficina_destino || 'SIN OFICINA';
      if (!acumConcesionario[of]) acumConcesionario[of] = { abiertas: 0, criticas: 0, sumaDias: 0 };
      acumConcesionario[of].abiertas += 1;
      acumConcesionario[of].sumaDias += g.dias_sin_movimiento ?? 0;
      if (calcularSemaforoGuia(g.dias_sin_movimiento).nivel === 'ROJO') acumConcesionario[of].criticas += 1;
    });
    const concesionariosCriticos = Object.entries(acumConcesionario)
      .map(([oficina, d]) => ({
        oficina,
        abiertas: d.abiertas,
        criticas: d.criticas,
        promedioDias: d.abiertas ? Number((d.sumaDias / d.abiertas).toFixed(1)) : null,
      }))
      .filter((o) => o.criticas > 0)
      .sort((a, b) => b.criticas - a.criticas)
      .slice(0, 5);

    // ============================================================
    // Top oficinas/concesionarios por VOLUMEN de guías abiertas (no
    // solo las críticas), con el Ciclo (etapa del pipeline) donde se
    // concentran — para ver dónde está atorado el mayor volumen, no
    // solo dónde está lo más urgente.
    // ============================================================
    const acumAbiertasPorOficina: Record<string, { total: number; porCiclo: Record<string, number> }> = {};
    abiertasLista.forEach((g) => {
      const of = g.oficina_destino || 'SIN OFICINA';
      if (!acumAbiertasPorOficina[of]) acumAbiertasPorOficina[of] = { total: 0, porCiclo: {} };
      acumAbiertasPorOficina[of].total += 1;
      const ciclo = obtenerCiclo(g.estado_guia);
      acumAbiertasPorOficina[of].porCiclo[ciclo] = (acumAbiertasPorOficina[of].porCiclo[ciclo] || 0) + 1;
    });
    const topAbiertasPorOficina = Object.entries(acumAbiertasPorOficina)
      .map(([oficina, d]) => {
        const cicloTop = Object.entries(d.porCiclo).sort((a, b) => b[1] - a[1])[0];
        return {
          oficina,
          region: obtenerRegion(oficina),
          total: d.total,
          cicloDominante: cicloTop ? cicloTop[0] : '—',
          cantidadEnCiclo: cicloTop ? cicloTop[1] : 0,
        };
      })
      .sort((a, b) => b.total - a.total)
      .slice(0, 5);

    // ============================================================
    // Retornos abiertos en seguimiento crítico (Rojo, 5+ días), por
    // Oficina/Concesionario (mezclados, con Región para distinguirlos —
    // mismo criterio que topAbiertasPorOficina) y su Ciclo dominante.
    // Distinto de oficinasCriticas, que es sobre guías ORIGINALES.
    // ============================================================
    const retornosAbiertosListaSimplificado = guias.filter((g) => esRetornoAmplio(g) && (g.es_retorno ? esRetornoAbiertoPorEstado(g) : isAbiertaPorEstado(g)));
    const acumRetornosCriticos: Record<string, { retornosAbiertos: number; criticos: number; porCiclo: Record<string, number> }> = {};
    retornosAbiertosListaSimplificado.forEach((g) => {
      const of = g.oficina_destino || 'SIN OFICINA';
      if (!acumRetornosCriticos[of]) acumRetornosCriticos[of] = { retornosAbiertos: 0, criticos: 0, porCiclo: {} };
      acumRetornosCriticos[of].retornosAbiertos += 1;
      const esCritico = calcularSemaforoGuia(g.dias_sin_movimiento).nivel === 'ROJO';
      if (esCritico) {
        acumRetornosCriticos[of].criticos += 1;
        const ciclo = obtenerCiclo(g.estado_guia);
        acumRetornosCriticos[of].porCiclo[ciclo] = (acumRetornosCriticos[of].porCiclo[ciclo] || 0) + 1;
      }
    });
    const retornosCriticosPorOficina = Object.entries(acumRetornosCriticos)
      .map(([oficina, d]) => {
        const cicloTop = Object.entries(d.porCiclo).sort((a, b) => b[1] - a[1])[0];
        return {
          oficina,
          region: obtenerRegion(oficina),
          retornosAbiertos: d.retornosAbiertos,
          criticos: d.criticos,
          cicloDominante: cicloTop ? cicloTop[0] : '—',
        };
      })
      .filter((o) => o.criticos > 0)
      .sort((a, b) => b.criticos - a.criticos)
      .slice(0, 5);

    // ============================================================
    // Comparativo de efectividad mes a mes — usa guiasBaseTendencias
    // (independiente del filtro de Periodo) para que siga mostrando la
    // comparación aunque haya un mes específico seleccionado.
    // ============================================================
    const MAX_MESES_COMPARATIVO = 6; // limita el largo si el corte abarca muchos meses
    // Sin límite: se muestran todos los clientes que tenga el corte, no
    // solo un Top N — tendenciaMensualPorCampo ordena por volumen, así
    // que el orden de filas ya queda de mayor a menor.
    const MAX_CLIENTES_COMPARATIVO = 999;

    const tendenciaVol = tendenciaMensualPorCampo(guiasBaseTendencias, null, 'volumen');
    const comparativoVolumen = tendenciaVol.datos.slice(-MAX_MESES_COMPARATIVO).map((d) => ({
      mes: d.mes,
      valor: d.TOTAL as number | null,
    }));

    const tendenciaEf = tendenciaMensualPorCampo(guiasBaseTendencias, null, 'efectividad');
    const comparativoEfectividad = tendenciaEf.datos.slice(-MAX_MESES_COMPARATIVO).map((d) => ({
      mes: d.mes,
      efectividad: d.TOTAL as number | null,
    }));

    // Comparativo de temporalidad mes a mes (% dentro de 15 días).
    const tendenciaTemp = tendenciaMensualPorCampo(guiasBaseTendencias, null, 'temporalidad');
    const comparativoTemporalidad = tendenciaTemp.datos.slice(-MAX_MESES_COMPARATIVO).map((d) => ({
      mes: d.mes,
      valor: d.TOTAL as number | null,
    }));

    // Mismos 3 comparativos, desglosados por Cliente — solo si hay más de
    // un cliente en el corte (con 1 solo sería idéntico al Total). Se
    // arma como matriz (filas=cliente, columnas=mes) para no repetir una
    // tabla completa por cada cliente.
    function aMatrizPorCliente(
      tendencia: { datos: ReturnType<typeof tendenciaMensualPorCampo>['datos']; series: string[] }
    ): { meses: string[]; filas: Array<{ cliente: string; valores: Array<number | null> }> } {
      const mesesRecortados = tendencia.datos.slice(-MAX_MESES_COMPARATIVO).map((d) => d.mes);
      const filas = tendencia.series.map((cliente) => ({
        cliente,
        valores: mesesRecortados.map((mes) => {
          const punto = tendencia.datos.find((d) => d.mes === mes);
          return (punto?.[cliente] as number | null) ?? null;
        }),
      }));
      return { meses: mesesRecortados, filas };
    }

    const esMultiClienteReporte = clientesDistintos.length > 1;
    const comparativoVolumenPorCliente = esMultiClienteReporte
      ? aMatrizPorCliente(tendenciaMensualPorCampo(guiasBaseTendencias, 'cliente', 'volumen', MAX_CLIENTES_COMPARATIVO))
      : null;
    const comparativoEfectividadPorCliente = esMultiClienteReporte
      ? aMatrizPorCliente(tendenciaMensualPorCampo(guiasBaseTendencias, 'cliente', 'efectividad', MAX_CLIENTES_COMPARATIVO))
      : null;
    const comparativoTemporalidadPorCliente = esMultiClienteReporte
      ? aMatrizPorCliente(tendenciaMensualPorCampo(guiasBaseTendencias, 'cliente', 'temporalidad', MAX_CLIENTES_COMPARATIVO))
      : null;

    // Comparativo general por Región — efectividad y temporalidad juntas.
    const porRegion = efectividadYTemporalidadPorCampo(guias, (g) => obtenerRegion(g.oficina_destino));
    const comparativoRegion = porRegion
      .sort((a, b) => b.total - a.total)
      .map((r) => ({
        region: r.key,
        total: r.total,
        efectividad: r.efectividad,
        pctDentroDe15Dias: r.pctVerde,
      }));

    // ============================================================
    // Peor oficina DENTRO de cada región (mismo score volumen×(100-ef.)
    // que "Oficinas que Requieren Atención", pero acotado región por
    // región) — para el hallazgo de "compartir plan de acción por plaza".
    // Incluye TODAS las regiones, Concesionarios y Virtual también, ya
    // que ahora los hallazgos se agrupan por región (Concesionarios como
    // su propia región dentro del agrupado).
    // ============================================================
    const VOLUMEN_MINIMO_REGION = 10;
    const regionesConDatos = [...new Set(porOficina.map((o) => obtenerRegion(o.key)))];
    const peorOficinaPorRegion = regionesConDatos
      .map((region) => {
        const oficinasRegion = porOficina.filter(
          (o) => obtenerRegion(o.key) === region && o.total >= VOLUMEN_MINIMO_REGION && o.efectividad !== null
        );
        if (!oficinasRegion.length) return null;
        const peor = [...oficinasRegion]
          .map((o) => ({ ...o, score: o.total * (100 - (o.efectividad ?? 100)) }))
          .sort((a, b) => b.score - a.score)[0];
        return { region, oficina: peor.key, total: peor.total, efectividad: peor.efectividad };
      })
      .filter((r): r is { region: string; oficina: string; total: number; efectividad: number | null } => r !== null);

    // ============================================================
    // Crítico por UMBRAL FIJO, independiente del score de volumen — a
    // diferencia de peorOficinaPorRegion (que solo elige UNA oficina por
    // región, la de mayor score), esto detecta CUALQUIER oficina o
    // concesionario con efectividad muy baja y volumen representativo,
    // aunque otra plaza de la misma región tenga más volumen total. Sin
    // este filtro, una plaza pequeña pero muy crítica (ej. Chihuahua con
    // 34.7% de efectividad) puede quedar oculta detrás de una plaza más
    // grande pero menos grave (ej. Ciudad Juárez con 56% de efectividad
    // pero mayor volumen) — validado con datos reales de sep-2026.
    // ============================================================
    const UMBRAL_OFICINA_CRITICA = 35;
    const UMBRAL_CONCESIONARIO_CRITICO = 40;
    const VOLUMEN_REPRESENTATIVO = 100;

    const oficinasCriticasPorUmbral = porOficina
      .filter((o) => {
        const region = regionDeReporte(o.key);
        return (
          region !== 'CONCESIONARIOS' &&
          region !== 'VIRTUAL' &&
          o.efectividad !== null &&
          o.efectividad < UMBRAL_OFICINA_CRITICA &&
          o.total >= VOLUMEN_REPRESENTATIVO
        );
      })
      .map((o) => ({ region: obtenerRegion(o.key), oficina: o.key, total: o.total, efectividad: o.efectividad as number }))
      .sort((a, b) => a.efectividad - b.efectividad);

    const concesionariosCriticosPorUmbral = porOficina
      .filter(
        (o) =>
          regionDeReporte(o.key) === 'CONCESIONARIOS' &&
          o.efectividad !== null &&
          o.efectividad < UMBRAL_CONCESIONARIO_CRITICO &&
          o.total >= VOLUMEN_REPRESENTATIVO
      )
      .map((o) => ({ oficina: o.key, total: o.total, efectividad: o.efectividad as number }))
      .sort((a, b) => a.efectividad - b.efectividad);

    // ============================================================
    // Top 5 oficinas / Top 5 concesionarios con MÁS días promedio en
    // "resolver" (Recibido Oficina → resolución) — solo guías
    // ORIGINALES (no retornos). Usa el mismo criterio de resolución que
    // el resto de la app (diasRecibidoOficinaHastaResolucion): Entregada
    // → F_Confirmación; Devolución → F_Confirmación; Abierta → HOY (el
    // reloj sigue corriendo, no se excluye solo porque aún no se resuelva).
    // ============================================================
    const MINIMO_GUIAS_DIAS_ENTREGA = 5;
    const acumDiasEntrega: Record<string, { suma: number; count: number }> = {};
    guiasOriginales.forEach((g) => {
      const dias = diasRecibidoOficinaHastaResolucion(g);
      if (dias === null) return;
      const of = g.oficina_destino || 'SIN OFICINA';
      if (!acumDiasEntrega[of]) acumDiasEntrega[of] = { suma: 0, count: 0 };
      acumDiasEntrega[of].suma += dias;
      acumDiasEntrega[of].count += 1;
    });
    const promedioDiasPorOficina = Object.entries(acumDiasEntrega)
      .filter(([, d]) => d.count >= MINIMO_GUIAS_DIAS_ENTREGA)
      .map(([oficina, d]) => ({
        oficina,
        region: regionDeReporte(oficina),
        promedioDias: Number((d.suma / d.count).toFixed(1)),
        totalGuias: d.count,
      }));
    const topOficinasDiasEntrega = promedioDiasPorOficina
      .filter((o) => o.region !== 'CONCESIONARIOS' && o.region !== 'VIRTUAL')
      .sort((a, b) => b.promedioDias - a.promedioDias)
      .slice(0, 5)
      .map(({ oficina, promedioDias, totalGuias }) => ({ oficina, promedioDias, totalGuias }));
    const topConcesionariosDiasEntrega = promedioDiasPorOficina
      .filter((o) => o.region === 'CONCESIONARIOS')
      .sort((a, b) => b.promedioDias - a.promedioDias)
      .slice(0, 5)
      .map(({ oficina, promedioDias, totalGuias }) => ({ oficina, promedioDias, totalGuias }));

    // Peor oficina en días de entrega, DENTRO de cada región (para el
    // agrupado de hallazgos por región).
    const peorDiasEntregaPorRegion = new Map<string, { oficina: string; promedioDias: number }>();
    promedioDiasPorOficina.forEach((o) => {
      const actual = peorDiasEntregaPorRegion.get(o.region);
      if (!actual || o.promedioDias > actual.promedioDias) {
        peorDiasEntregaPorRegion.set(o.region, { oficina: o.oficina, promedioDias: o.promedioDias });
      }
    });

    // ============================================================
    // Regla 80/20: qué oficinas concentran el 80% del volumen total, y
    // qué oficinas concentran el 80% de las guías "no efectivas"
    // (devoluciones + abiertas — las que arrastran la efectividad hacia
    // abajo). `porOficina` ya trae total/entregadas/devoluciones/
    // abiertas por oficina desde el cálculo de arriba.
    // ============================================================
    const paretoVolumen = calcularPareto(porOficina.map((o) => ({ key: o.key, valor: o.total })));
    const paretoNoEfectivas = calcularPareto(
      porOficina.map((o) => ({ key: o.key, valor: o.devoluciones + o.abiertas }))
    );

    // ============================================================
    // Top excepción POR cliente (no el top general) — para ver si
    // distintos clientes tienen distintos tipos de problema. Sin límite:
    // se incluyen TODOS los clientes del corte que tengan al menos una
    // excepción registrada, no un Top N.
    // ============================================================
    const topExcepcionesPorCliente = clientesDistintos
      .map((cliente) => {
        const guiasCliente = guias.filter((g) => g.cliente === cliente);
        const resumen = calcularResumenExcepciones(guiasCliente, 1);
        return {
          cliente,
          excepcion: resumen.porTipo[0]?.key || '',
          cantidad: resumen.porTipo[0]?.count || 0,
          totalConExcepcion: resumen.total,
        };
      })
      .filter((c) => c.excepcion)
      .sort((a, b) => b.cantidad - a.cantidad);

    // ============================================================
    // Hallazgos automáticos — separados en "generales" (a nivel de todo
    // el corte) y "por región" (un grupo de mensajes por cada región,
    // Concesionarios incluida como su propia región).
    // ============================================================
    const hallazgosGenerales: string[] = [];
    const hallazgosPorRegionMap: Record<string, string[]> = {};
    function agregarHallazgoRegion(region: string, mensaje: string) {
      if (!hallazgosPorRegionMap[region]) hallazgosPorRegionMap[region] = [];
      hallazgosPorRegionMap[region].push(mensaje);
    }

    if (paretoVolumen.filas.length) {
      hallazgosGenerales.push(
        `El 80% del volumen total se concentra en ${paretoVolumen.filas.length} de ${paretoVolumen.totalOficinas} oficinas (${paretoVolumen.pctOficinas}%).`
      );
    }
    if (paretoNoEfectivas.filas.length) {
      hallazgosGenerales.push(
        `El 80% de las guías no efectivas (devoluciones + abiertas) se concentra en ${paretoNoEfectivas.filas.length} de ${paretoNoEfectivas.totalOficinas} oficinas (${paretoNoEfectivas.pctOficinas}%).`
      );
    }
    if (comparativoEfectividad.length >= 2) {
      const ultimo = comparativoEfectividad[comparativoEfectividad.length - 1];
      const anterior = comparativoEfectividad[comparativoEfectividad.length - 2];
      if (ultimo.efectividad !== null && anterior.efectividad !== null) {
        const delta = Number((ultimo.efectividad - anterior.efectividad).toFixed(1));
        if (Math.abs(delta) >= 3) {
          // La efectividad de un mes reciente es, matemáticamente, un piso
          // (no un techo): mientras haya guías abiertas de ese mes sin
          // resolver, solo pueden sumar a "entregadas" o quedar igual al
          // convertirse en devolución — nunca bajan el % ya calculado. Por
          // eso, si bajó, se aclara que es una cifra preliminar que puede
          // subir; si subió, se reporta sin ese matiz (no hace falta
          // advertencia para una buena noticia).
          const mensaje =
            delta > 0
              ? `La efectividad subió ${Math.abs(delta)} puntos en ${formatearPeriodo(ultimo.mes)} respecto al mes anterior.`
              : `La efectividad de ${formatearPeriodo(ultimo.mes)} está ${Math.abs(delta)} puntos por debajo del mes anterior — cifra preliminar, ya que aún hay guías abiertas en proceso que podrían elevar este porcentaje conforme se resuelvan.`;
          hallazgosGenerales.push(mensaje);
        }
      }
    }
    if (oficinasCriticas.length) {
      const totalCriticas = oficinasCriticas.reduce((s, o) => s + o.criticas, 0);
      hallazgosGenerales.push(
        `${totalCriticas.toLocaleString('es-MX')} guías están en seguimiento crítico (5+ días sin movimiento), concentradas principalmente en ${oficinasCriticas[0].oficina}.`
      );
    }
    if (pendientes30Mas > 0) {
      hallazgosGenerales.push(`${pendientes30Mas.toLocaleString('es-MX')} guías llevan 30+ días sin movimiento y requieren cierre operativo.`);
    }
    if (retornosAbiertos > 0) {
      hallazgosGenerales.push(`${retornosAbiertos.toLocaleString('es-MX')} retornos siguen abiertos (el paquete de la devolución aún no llega).`);
    }
    if (topExcepcionesPorCliente.length) {
      const top = topExcepcionesPorCliente[0];
      hallazgosGenerales.push(`El cliente con la excepción más concentrada es ${top.cliente}: "${top.excepcion}" (${top.cantidad.toLocaleString('es-MX')} guías).`);
    }
    // "Quién tarda más en resolver" a nivel de TODA la red — antes solo
    // existía el desglose por región (peorDiasEntregaPorRegion, más abajo);
    // faltaba esta versión general en Principales Hallazgos.
    if (topOficinasDiasEntrega.length) {
      const peor = topOficinasDiasEntrega[0];
      hallazgosGenerales.push(
        `La oficina que más tarda en resolver (Recibido Oficina → Confirmación) es ${peor.oficina}: ${peor.promedioDias} días en promedio (${peor.totalGuias.toLocaleString('es-MX')} guías).`
      );
    }
    if (topConcesionariosDiasEntrega.length) {
      const peor = topConcesionariosDiasEntrega[0];
      hallazgosGenerales.push(
        `El concesionario que más tarda en resolver es ${peor.oficina}: ${peor.promedioDias} días en promedio (${peor.totalGuias.toLocaleString('es-MX')} guías).`
      );
    }

    if (oficinasCriticasPorUmbral.length) {
      const peor = oficinasCriticasPorUmbral[0];
      const faltaEntregar = Number((100 - peor.efectividad).toFixed(1));
      hallazgosGenerales.push(
        `🚨 ${peor.oficina} sigue en situación crítica: ${peor.efectividad}% de efectividad (${peor.total.toLocaleString('es-MX')} guías) — la más baja de la red entre las oficinas con volumen representativo (${faltaEntregar}% de sus guías no se entrega).`
      );
      if (oficinasCriticasPorUmbral.length > 1) {
        const resto = oficinasCriticasPorUmbral
          .slice(1)
          .map((o) => `${o.oficina} (${o.efectividad}%, ${o.total.toLocaleString('es-MX')} guías)`)
          .join(', ');
        hallazgosGenerales.push(`También por debajo de ${UMBRAL_OFICINA_CRITICA}% con volumen representativo: ${resto}.`);
      }
    }
    if (concesionariosCriticosPorUmbral.length) {
      const lista = concesionariosCriticosPorUmbral
        .map((c) => `${c.oficina} (${c.efectividad}%, ${c.total.toLocaleString('es-MX')} guías)`)
        .join(', ');
      hallazgosGenerales.push(
        `⚠️ ${concesionariosCriticosPorUmbral.length} concesionario(s) están por debajo de ${UMBRAL_CONCESIONARIO_CRITICO}% con volumen que impacta el indicador general: ${lista}.`
      );
    }

    // Por región: peor oficina por efectividad + peor oficina por días de
    // entrega, cada una en el grupo de SU región (Concesionarios incluida).
    // Si esa oficina YA supera el umbral que piden los clientes COD (60%),
    // el mensaje es más suave: sigue siendo la más rezagada DENTRO de su
    // región (área de oportunidad frente a sus pares), pero no amerita un
    // plan de acción urgente — a diferencia de una oficina que de verdad
    // está por debajo del objetivo.
    const UMBRAL_EFECTIVIDAD_COD = 60;
    peorOficinaPorRegion.forEach((p) => {
      const superaObjetivo = p.efectividad !== null && p.efectividad >= UMBRAL_EFECTIVIDAD_COD;
      const mensaje = superaObjetivo
        ? `${p.oficina} es la oficina relativamente más rezagada dentro de la región (${p.total.toLocaleString('es-MX')} guías, ${p.efectividad}% de efectividad) — sí tiene área de oportunidad frente a sus pares, pero ya está por encima del 60% objetivo, no requiere plan de acción urgente.`
        : `La oficina con mayor oportunidad de mejora es ${p.oficina} (${p.total.toLocaleString('es-MX')} guías, ${p.efectividad}% de efectividad) — se recomienda compartir la situación de la plaza, informar las áreas de oportunidad, y definir un plan de acción para mejorar la efectividad.`;
      agregarHallazgoRegion(p.region, mensaje);
    });
    // Oficinas/concesionarios críticos por umbral fijo: se agregan además
    // del "peor por región" de arriba (no lo reemplazan), evitando mensaje
    // duplicado si coinciden en la misma oficina.
    oficinasCriticasPorUmbral.forEach((o) => {
      const yaMencionada = peorOficinaPorRegion.some((p) => p.region === o.region && p.oficina === o.oficina);
      if (yaMencionada) return;
      agregarHallazgoRegion(
        o.region,
        `${o.oficina} (${o.total.toLocaleString('es-MX')} guías, ${o.efectividad}% de efectividad) sigue crítica de forma persistente — con volumen representativo, no debe perderse de vista aunque otras oficinas de la región tengan más volumen total.`
      );
    });
    if (concesionariosCriticosPorUmbral.length) {
      concesionariosCriticosPorUmbral.forEach((c) => {
        agregarHallazgoRegion(
          'CONCESIONARIOS',
          `${c.oficina} (${c.total.toLocaleString('es-MX')} guías, ${c.efectividad}%) está por debajo del ${UMBRAL_CONCESIONARIO_CRITICO}% con volumen que impacta el indicador — requiere atención, no solo el que tenga más volumen total.`
        );
      });
    }
    peorDiasEntregaPorRegion.forEach((info, region) => {
      agregarHallazgoRegion(
        region,
        `La oficina con más días promedio en resolver (Recibido Oficina → Confirmación, o contra hoy si sigue abierta) es ${info.oficina}: ${info.promedioDias} días.`
      );
    });

    // ============================================================
    // Objetivo de efectividad COD: la mayoría de clientes con este
    // esquema piden entre 60-65%. Si la efectividad general no llega al
    // mínimo de ese rango (60%), se pide un plan de acción — el mensaje
    // general va en "generales", y el déficit de cada región va en el
    // grupo de esa región.
    // ============================================================
    if (efectividad !== null && efectividad < UMBRAL_EFECTIVIDAD_COD) {
      hallazgosGenerales.push(
        `La efectividad general (${efectividad}%) está por debajo del rango que la mayoría de clientes COD solicita (60-65%) — se recomienda compartir un plan de acción para elevar el porcentaje.`
      );
      comparativoRegion
        .filter((r) => r.efectividad !== null && r.efectividad < UMBRAL_EFECTIVIDAD_COD)
        .forEach((r) => {
          const faltante = Number((UMBRAL_EFECTIVIDAD_COD - (r.efectividad as number)).toFixed(1));
          agregarHallazgoRegion(r.region, `Efectividad: ${r.efectividad}% — faltan ${faltante} puntos para llegar al 60% que piden los clientes COD.`);
        });
    }

    const hallazgosPorRegion = Object.entries(hallazgosPorRegionMap)
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([region, mensajes]) => ({ region, mensajes }));

    exportReporteSimplificadoPDF(
      {
        cliente: clienteTexto,
        periodoTexto,
        totalGuias: guias.length,
        kpis: {
          totalProcesadas: guiasOriginales.length,
          entregadas,
          devoluciones,
          abiertas,
          efectividad,
          efectividadOficinas,
          efectividadConcesionarios,
          recibofConfirmacion: temporalidadGeneral?.recibofConfirmacion ?? null,
          pctDentroDe15Dias: temporalidadGeneral?.pctVerde ?? null,
        },
        oficinasAtencion,
        concesionariosAtencion,
        oficinasCriticas,
        concesionariosCriticos,
        topAbiertasPorOficina,
        retornosCriticosPorOficina,
        topOficinasDiasEntrega,
        topConcesionariosDiasEntrega,
        comparativoVolumen,
        comparativoEfectividad,
        comparativoTemporalidad,
        comparativoVolumenPorCliente,
        comparativoEfectividadPorCliente,
        comparativoTemporalidadPorCliente,
        comparativoRegion,
        paretoVolumen,
        paretoNoEfectivas,
        topExcepcionesPorCliente,
        hallazgosGenerales,
        hallazgosPorRegion,
        retornosAbiertos,
        pendientes30Mas,
      },
      ventana
    );
  }

  function generarYEscribirReporte(ventana: Window) {
    const clientesDistintos = [...new Set(guias.map((g) => g.cliente).filter(Boolean))] as string[];
    const clienteTexto =
      clientesDistintos.length === 1
        ? clientesDistintos[0]
        : clientesDistintos.length > 1
          ? `Varios clientes (${clientesDistintos.length})`
          : 'Sin cliente';

    const mesesDoc = guias
      .map((g) => g.f_documentacion)
      .filter((f): f is string => !!f)
      .sort();
    const periodoTexto =
      mesesDoc.length > 0
        ? (() => {
            const primero = mesesDoc[0].slice(0, 7);
            const ultimo = mesesDoc[mesesDoc.length - 1].slice(0, 7);
            return primero === ultimo ? formatearPeriodo(primero) : `${formatearPeriodo(primero)} — ${formatearPeriodo(ultimo)}`;
          })()
        : 'Sin fecha';

    // 1) KPIs de Resumen — misma definición EXACTA que ResumenModule.tsx
    // (antes usaba esRetornoAmplio() para "Guías de Retorno", que cuenta
    // algo distinto — TODAS las guías clasificadas como retorno de
    // cualquier forma, incluyendo "posible retorno de otro periodo" que
    // son filas físicas separadas — por eso podía superar Devoluciones,
    // cosa que no debería pasar nunca: Guías de Retorno es un
    // SUBCONJUNTO de Devoluciones, las que además tienen su retorno
    // referenciado).
    const guiasOriginales = guias.filter(esGuiaOriginal);
    const entregadas = guiasOriginales.filter((g) => isEntregada(g.estado_guia)).length;
    const devoluciones = guiasOriginales.filter((g) => g.es_devolucion).length;
    const abiertasLista = guiasOriginales.filter((g) => isAbiertaPorEstado(g));
    const abiertas = abiertasLista.length;
    const posibleRetornoOtroPeriodo = guias.filter((g) => g.es_posible_retorno_otro_periodo).length;
    const predoc = guias.filter((g) => g.es_predoc).length;
    const documentadas = guias.filter((g) => g.es_documentada).length;
    const canceladas = guias.filter(
      (g) => isCancelada(g.estado_guia) && !esRetornoAmplio(g) && !g.es_predoc && !g.es_documentada
    ).length;

    // Mapa guía→fila propia del retorno, construido del set COMPLETO (sin
    // filtro de oficina/entidad aplicado) — un retorno casi siempre vive
    // en una oficina distinta a la de la devolución original. Mismo
    // patrón que ResumenModule.tsx/DevolucionesModule.tsx.
    const retornoPorGuia = new Map<string, Guia>();
    guias.forEach((g) => {
      if (g.es_retorno && g.guia) retornoPorGuia.set(g.guia, g);
    });

    const devolucionesConRetorno = guiasOriginales.filter((g) => g.es_devolucion && g.retorno_guia);
    const guiasDeRetorno = devolucionesConRetorno.length;
    const retornosAbiertosCount = devolucionesConRetorno.filter(
      (g) => !retornoEstaEntregado(g, g.retorno_guia ? retornoPorGuia.get(g.retorno_guia) : undefined)
    ).length;
    const efectividad = calcularEfectividad(entregadas, devoluciones, abiertas);
    // Efectividad agregada de TODAS las oficinas juntas (excluye
    // Concesionarios y Virtual) y de TODOS los concesionarios juntos —
    // ver mismo cálculo/comentario en el bloque del Resumen más arriba.
    const guiasOriginalesOficinas = guiasOriginales.filter((g) => {
      const region = regionDeReporte(g.oficina_destino);
      return region !== 'CONCESIONARIOS' && region !== 'VIRTUAL';
    });
    const guiasOriginalesConcesionarios = guiasOriginales.filter((g) => regionDeReporte(g.oficina_destino) === 'CONCESIONARIOS');
    const efectividadOficinas = calcularEfectividad(
      guiasOriginalesOficinas.filter((g) => isEntregada(g.estado_guia)).length,
      guiasOriginalesOficinas.filter((g) => g.es_devolucion).length,
      guiasOriginalesOficinas.filter((g) => isAbiertaPorEstado(g)).length
    );
    const efectividadConcesionarios = calcularEfectividad(
      guiasOriginalesConcesionarios.filter((g) => isEntregada(g.estado_guia)).length,
      guiasOriginalesConcesionarios.filter((g) => g.es_devolucion).length,
      guiasOriginalesConcesionarios.filter((g) => isAbiertaPorEstado(g)).length
    );

    // 2) KPIs de Temporalidad (resumen general del corte actual)
    const temporalidadGeneral = temporalidadPorCampo(guias, () => 'TOTAL')[0] ?? null;

    // 3) Tendencias (Total) — sobre guiasBaseTendencias (sin filtro de Periodo)
    const tendenciaVolumen = tendenciaMensualPorCampo(guiasBaseTendencias, null, 'volumen');
    const tendenciaEfectividad = tendenciaMensualPorCampo(guiasBaseTendencias, null, 'efectividad');
    const tendenciaTemporalidad = tendenciaMensualPorCampo(guiasBaseTendencias, null, 'temporalidad');

    // 4) Efectividad + Temporalidad por Región → Oficina
    const regionOficina = efectividadTemporalidadPorRegionOficina(guias);

    // 5) Efectividad + Temporalidad por Cliente
    const porCliente = efectividadYTemporalidadPorCampo(guias, 'cliente');

    // 6) y 7) Resumen de Guías Abiertas / Retornos Abiertos, por Región/Oficina/Estado
    const retornosAbiertosLista = guias.filter((g) => esRetornoAmplio(g) && (g.es_retorno ? esRetornoAbiertoPorEstado(g) : isAbiertaPorEstado(g)));
    const resumenGuiasAbiertas = agruparPorRegionOficinaEstado(abiertasLista);
    const resumenRetornosAbiertos = agruparPorRegionOficinaEstado(retornosAbiertosLista);

    // Subtabla de Guías Abiertas por Ciclo (etapa del pipeline), dentro
    // de la sección de Guías Abiertas — mismo orden Entrada→Distribución→
    // Recepción→Ruta→Resguardo que usan los demás módulos.
    const gruposCiclo: Record<string, number> = {};
    abiertasLista.forEach((g) => {
      const ciclo = obtenerCiclo(g.estado_guia);
      gruposCiclo[ciclo] = (gruposCiclo[ciclo] || 0) + 1;
    });
    const abiertasPorCiclo = ORDEN_CICLOS.filter((c) => gruposCiclo[c]).map((c) => ({ key: c, count: gruposCiclo[c] }));

    // 8) Top Excepciones
    const resumenExc = calcularResumenExcepciones(guias, 10);

    exportReporteConsolidadoPDF(
      {
        cliente: clienteTexto,
        periodoTexto,
        totalGuias: guias.length,
        kpisResumen: {
          totalProcesadas: guiasOriginales.length,
          entregadas,
          devoluciones,
          guiasDeRetorno,
          posibleRetornoOtroPeriodo,
          abiertas,
          retornosAbiertos: retornosAbiertosCount,
          efectividad,
          efectividadOficinas,
          efectividadConcesionarios,
          predoc,
          documentadas,
          canceladas,
        },
        temporalidadGeneral,
        tendenciaVolumen,
        tendenciaEfectividad,
        tendenciaTemporalidad,
        regionOficina,
        porCliente,
        resumenGuiasAbiertas,
        abiertasPorCiclo,
        totalAbiertas: abiertas,
        resumenRetornosAbiertos,
        topExcepciones: resumenExc.porTipo,
        totalConExcepcion: resumenExc.total,
      },
      ventana
    );
  }

  // Exportes de detalle completo (Excel) — con Tipo (Original/Retorno),
  // Acción, y Seguimiento (mismo criterio que en Abiertas: si hay alertas
  // registradas se muestra el conteo, si no, la descripción neutral del
  // nivel calculado); el PDF solo trae el resumen agrupado.
  async function construirSeguimientoPorGuia(): Promise<Map<string, { alertas: number; cerrado: boolean }>> {
    const res = await fetch('/api/alertas-guia');
    const json = await res.json();
    const eventos: AlertaGuiaEvento[] = json.eventos || [];
    const map = new Map<string, { alertas: number; cerrado: boolean }>();
    eventos.forEach((ev) => {
      const actual = map.get(ev.guia) || { alertas: 0, cerrado: false };
      if (ev.nivel === 'CERRADO') {
        actual.cerrado = true;
      } else {
        actual.alertas += 1;
        actual.cerrado = false;
      }
      map.set(ev.guia, actual);
    });
    return map;
  }

  async function exportarExcelGuiasAbiertas() {
    const abiertasLista = guias.filter((g) => esGuiaOriginal(g) && isAbiertaPorEstado(g));
    const seguimientoPorGuia = await construirSeguimientoPorGuia();
    exportToExcel(
      abiertasLista,
      [
        { header: 'Guía', value: (g: Guia) => g.guia || '' },
        { header: 'Cliente', value: (g: Guia) => g.cliente || '' },
        { header: 'Tipo', value: () => 'Original' },
        { header: 'Estado', value: (g: Guia) => g.estado_guia || '' },
        { header: 'Oficina Destino', value: (g: Guia) => g.oficina_destino || '' },
        { header: 'Entidad', value: (g: Guia) => g.entidad_destinatario || '' },
        { header: 'Región', value: (g: Guia) => obtenerRegion(g.oficina_destino) },
        { header: 'Ciclo', value: (g: Guia) => obtenerCiclo(g.estado_guia) },
        { header: 'Acción', value: (g: Guia) => accionEfectiva(g) || '' },
        { header: 'Días sin Mov.', value: (g: Guia) => g.dias_sin_movimiento ?? '' },
        {
          header: 'Seguimiento',
          value: (g: Guia) => {
            const seg = seguimientoPorGuia.get(g.guia) || { alertas: 0, cerrado: false };
            return calcularEtiquetaSeguimiento(g.dias_sin_movimiento, seg.alertas, seg.cerrado).texto;
          },
        },
        { header: 'Últ. Mov.', value: (g: Guia) => g.f_historia || '' },
        { header: 'Fecha Creación', value: (g: Guia) => g.f_documentacion || '' },
        { header: 'Doc→Plataforma (d)', value: (g: Guia) => diasEntreFechas(g.f_documentacion, g.fecha_plataforma) ?? '' },
        { header: 'Plataforma→1ra Ruta (d)', value: (g: Guia) => diasEntreFechas(g.fecha_plataforma, g.primera_ruta) ?? '' },
        { header: 'RecibOf→1ra Ruta (d)', value: (g: Guia) => diasEntreFechas(g.recibido_oficina, g.primera_ruta) ?? '' },
        { header: 'Plataforma→Confirmación (d)', value: (g: Guia) => diasEntreFechas(g.fecha_plataforma, g.f_confirmacion) ?? '' },
      ],
      'Guías Abiertas'
    );
  }

  async function exportarExcelRetornosAbiertos() {
    const retornosLista = guias.filter((g) => esRetornoAmplio(g) && (g.es_retorno ? esRetornoAbiertoPorEstado(g) : isAbiertaPorEstado(g)));
    const seguimientoPorGuia = await construirSeguimientoPorGuia();
    exportToExcel(
      retornosLista,
      [
        { header: 'Guía', value: (g: Guia) => g.guia || '' },
        { header: 'Cliente', value: (g: Guia) => g.cliente || '' },
        { header: 'Tipo', value: () => 'Retorno' },
        { header: 'Estado', value: (g: Guia) => g.estado_guia || '' },
        { header: 'Oficina Destino', value: (g: Guia) => g.oficina_destino || '' },
        { header: 'Entidad', value: (g: Guia) => g.entidad_destinatario || '' },
        { header: 'Región', value: (g: Guia) => obtenerRegion(g.oficina_destino) },
        { header: 'Ciclo', value: (g: Guia) => obtenerCiclo(g.estado_guia) },
        { header: 'Acción', value: (g: Guia) => accionEfectiva(g) || '' },
        { header: 'Días sin Mov.', value: (g: Guia) => g.dias_sin_movimiento ?? '' },
        {
          header: 'Seguimiento',
          value: (g: Guia) => {
            const seg = seguimientoPorGuia.get(g.guia) || { alertas: 0, cerrado: false };
            return calcularEtiquetaSeguimiento(g.dias_sin_movimiento, seg.alertas, seg.cerrado).texto;
          },
        },
        { header: 'Últ. Mov.', value: (g: Guia) => g.f_historia || '' },
        { header: 'Fecha Creación', value: (g: Guia) => g.f_documentacion || '' },
        { header: 'Doc→Plataforma (d)', value: (g: Guia) => diasEntreFechas(g.f_documentacion, g.fecha_plataforma) ?? '' },
        { header: 'Plataforma→1ra Ruta (d)', value: (g: Guia) => diasEntreFechas(g.fecha_plataforma, g.primera_ruta) ?? '' },
        { header: 'RecibOf→1ra Ruta (d)', value: (g: Guia) => diasEntreFechas(g.recibido_oficina, g.primera_ruta) ?? '' },
        { header: 'Plataforma→Confirmación (d)', value: (g: Guia) => diasEntreFechas(g.fecha_plataforma, g.f_confirmacion) ?? '' },
      ],
      'Retornos Abiertos'
    );
  }

  return (
    <div className="p-5 space-y-4">
      <div className="bg-white rounded-lg border border-[var(--vg-border)] p-6 text-center">
        <div className="text-[15px] font-bold text-[var(--vg-text)] mb-1">📋 Reporte Ejecutivo Consolidado</div>
        <div className="text-[12px] text-[var(--vg-text2)] max-w-xl mx-auto mb-5">
          Junta en un solo PDF: KPIs de Resumen, KPIs de Temporalidad, tendencias mensuales (Volumen/Efectividad/
          Temporalidad — siempre visibles, sin importar el filtro de Periodo), Efectividad + Temporalidad por
          Región→Oficina y por Cliente, el resumen de Guías Abiertas y Retornos Abiertos por Región/Oficina/Estado,
          y el Top de Excepciones.
        </div>
        <button
          onClick={generarReporte}
          className="text-[13px] font-semibold text-white bg-[var(--vg-blue)] rounded-md px-5 py-2.5 hover:opacity-90"
        >
          📄 Generar Reporte Ejecutivo Consolidado (PDF)
        </button>
        <div className="text-[10.5px] text-[var(--vg-text3)] mt-3">
          Respeta los filtros globales (Cliente, Oficina, Entidad) que tengas activos arriba.
        </div>
      </div>

      <div className="bg-white rounded-lg border border-[var(--vg-border)] p-6 text-center">
        <div className="text-[15px] font-bold text-[var(--vg-text)] mb-1">📄 Resumen Ejecutivo (1 página)</div>
        <div className="text-[12px] text-[var(--vg-text2)] max-w-xl mx-auto mb-5">
          Versión analítica de 1-2 páginas, pensada para dirección: hallazgos automáticos, oficinas que requieren
          atención (efectividad baja + volumen relevante), oficinas críticas por guías abiertas, comparativo de
          efectividad mes a mes, y el top de excepciones por cliente.
        </div>
        <button
          onClick={generarReporteSimplificado}
          className="text-[13px] font-semibold text-white bg-[#0891B2] rounded-md px-5 py-2.5 hover:opacity-90"
        >
          📄 Generar Resumen Ejecutivo (PDF)
        </button>
      </div>

      <div className="bg-white rounded-lg border border-[var(--vg-border)] p-5">
        <div className="text-[13px] font-bold mb-1">Detalle completo (Excel)</div>
        <div className="text-[11.5px] text-[var(--vg-text2)] mb-3">
          El PDF solo trae el resumen agrupado por Región/Oficina/Estado — para el listado guía por guía (con
          Tipo y Acción), descarga aquí:
        </div>
        <div className="flex gap-2.5 flex-wrap">
          <button
            onClick={exportarExcelGuiasAbiertas}
            className="text-[12px] font-semibold text-[var(--vg-text2)] border border-[var(--vg-border)] rounded-md px-3 py-1.5 hover:bg-[var(--vg-bg)]"
          >
            ⬇ Excel — Guías Abiertas
          </button>
          <button
            onClick={exportarExcelRetornosAbiertos}
            className="text-[12px] font-semibold text-[var(--vg-text2)] border border-[var(--vg-border)] rounded-md px-3 py-1.5 hover:bg-[var(--vg-bg)]"
          >
            ⬇ Excel — Retornos Abiertos
          </button>
        </div>
      </div>
    </div>
  );
}
