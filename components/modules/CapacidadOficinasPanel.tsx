'use client';

import { useMemo, useState } from 'react';
import { Guia } from '@/lib/types';
import { esGuiaOriginal, normalizarClave, tipoDeOficina, regionGeograficaDeConcesionario } from '@/lib/business-logic';
import { CAPACIDAD_OFICINAS } from '@/lib/capacidadOficinas';
import {
  ComposedChart,
  Bar,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts';
import { exportToExcel, exportToPDF } from '@/lib/export';
import { useSortableTable } from '@/lib/useSortableTable';
import SortableTh from '@/components/SortableTh';
import KpiCard from '@/components/KpiCard';

// ============================================================
// Capacidad vs. Recibido Oficina
// Cuenta, por oficina destino y por día de "Recibido Oficina", las guías
// ORIGINALES que llegaron y las compara con la capacidad diaria de la
// oficina (archivo "Capacidad por red"). La capacidad se compara por
// clasificación — COD / NO COD / UPS — y en total:
//   · COD    → la guía trae monto COD (cod > 0)
//   · UPS    → cliente United Parcel Service
//   · NO COD → todo lo demás
// Lunes–viernes = capacidad 'día normal' del archivo; sábado = columna 'sábado' del archivo;
// domingo = sin capacidad definida (no se evalúa).
// ============================================================

type Clase = 'cod' | 'noCod' | 'ups';
// Solo se evalúa la clasificación COD (guías con monto COD vs capacidad COD).
const CLASES: { key: Clase; label: string; color: string }[] = [{ key: 'cod', label: 'COD', color: '#B45309' }];
const COLOR_CAPACIDAD = '#DC2626';
const TODAS = '__RED__';
// Oficinas propias vs concesionarios (según el catálogo de regiones de VIGIA).
type Tipo = 'oficinas' | 'concesionarios';

const esCod = (g: Guia) => (g.cod ?? 0) > 0;

// 0 = domingo … 6 = sábado, a partir de 'YYYY-MM-DD' sin zona horaria.
function diaSemana(fecha: string): number {
  const [a, m, d] = fecha.split('-').map(Number);
  return new Date(Date.UTC(a, (m || 1) - 1, d || 1)).getUTCDay();
}
const NOMBRE_DIA = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
function fechaCorta(f: string): string {
  const p = f.split('-');
  return p.length === 3 ? `${p[2]}/${p[1]}` : f;
}
function fechaLarga(f: string): string {
  const p = f.split('-');
  return p.length === 3 ? `${NOMBRE_DIA[diaSemana(f)]} ${p[2]}/${p[1]}/${p[0]}` : f;
}
const n0 = (n: number) => Math.round(n).toLocaleString('es-MX');
const n1 = (n: number) => n.toLocaleString('es-MX', { maximumFractionDigits: 1 });

interface Conteo {
  cod: number;
  noCod: number;
  ups: number;
}
interface DiaOficina extends Conteo {
  fecha: string;
  total: number;
  capCod: number;
  capNoCod: number;
  capUps: number;
  capTotal: number;
  domingo: boolean; // domingo: sin capacidad definida, no se evalúa
  usoPct: number | null; // total / capTotal * 100 (null si no hay capacidad ese día)
  excedido: boolean; // total > capTotal
  excedente: number; // guías por encima de la capacidad total
  clasesExcedidas: string[];
}

// Capacidad COD tal cual el archivo: día normal y sábado. Domingo = 0.
interface CapCod {
  cod: number;
  codSab: number;
}
const capVacia: CapCod = { cod: 0, codSab: 0 };

function armarDia(fecha: string, c: Conteo, cap: CapCod): DiaOficina {
  const dow = diaSemana(fecha);
  const capCod = dow === 0 ? 0 : dow === 6 ? cap.codSab : cap.cod;
  const capNoCod = 0;
  const capUps = 0;
  // Solo COD: el "total" y la capacidad total son los de COD.
  const capTotal = capCod;
  const total = c.cod;
  const domingo = dow === 0;
  // Lun–sáb siempre se evalúa; si la capacidad del archivo es 0, cualquier guía COD la sobrepasa.
  const evalua = !domingo;
  const clasesExcedidas: string[] = [];
  return {
    fecha,
    ...c,
    total,
    capCod,
    capNoCod,
    capUps,
    capTotal,
    domingo,
    usoPct: evalua && capTotal > 0 ? (total / capTotal) * 100 : null,
    excedido: evalua && total > capTotal + 1e-9,
    excedente: evalua ? Math.max(0, total - capTotal) : 0,
    clasesExcedidas,
  };
}

interface ResumenOficina {
  oficina: string;
  region: string;
  capDia: number;
  capCod: number;
  capCodSab: number;
  capNoCod: number;
  capUps: number;
  recibidas: number;
  dias: number;
  promedio: number;
  pico: number;
  fechaPico: string;
  picoPct: number | null; // % de capacidad DEL MISMO día pico (guías pico ÷ capacidad de ese día)
  maxPct: number | null; // mayor % de uso de cualquier día (puede ser otro día, p.ej. un sábado)
  fechaMaxPct: string;
  diasExcedidos: number;
  pctDiasExcedidos: number;
  excedente: number;
  diasCodExcedido: number;
}

export default function CapacidadOficinasPanel({ guias }: { guias: Guia[] }) {
  const [region, setRegion] = useState<string>('TODAS');
  const [soloExcedidas, setSoloExcedidas] = useState(false);
  const [seleccion, setSeleccion] = useState<string>(TODAS);
  const [tipo, setTipo] = useState<Tipo>('oficinas');

  // Capacidad por oficina (clave normalizada → capacidad).
  const capPorOficina = useMemo(() => {
    const m = new Map<string, { oficina: string; region: string; tipo: Tipo; cap: CapCod }>();
    CAPACIDAD_OFICINAS.forEach((c) =>
      m.set(normalizarClave(c.oficina), {
        oficina: c.oficina,
        region: regionGeograficaDeConcesionario(c.oficina) || c.region,
        tipo: tipoDeOficina(c.oficina) === 'Concesionario' ? 'concesionarios' : 'oficinas',
        cap: { cod: c.cod, codSab: c.codSab },
      })
    );
    return m;
  }, []);

  // Guías originales con Recibido Oficina.
  const base = useMemo(() => guias.filter((g) => !!g.recibido_oficina && esGuiaOriginal(g) && esCod(g)), [guias]);

  // oficina(clave) → fecha → conteo por clase.
  const { porOficina, sinCapacidad } = useMemo(() => {
    const por = new Map<string, Map<string, Conteo>>();
    const sin = new Map<string, number>();
    base.forEach((g) => {
      const nombre = (g.oficina_destino || '').trim();
      if (!nombre) {
        sin.set('Sin dato', (sin.get('Sin dato') || 0) + 1);
        return;
      }
      const k = normalizarClave(nombre);
      if (!capPorOficina.has(k)) {
        sin.set(nombre, (sin.get(nombre) || 0) + 1);
        return;
      }
      // Solo el tipo elegido (oficinas o concesionarios); el otro se omite en silencio.
      if (capPorOficina.get(k)!.tipo !== tipo) return;
      const fecha = g.recibido_oficina as string;
      let dias = por.get(k);
      if (!dias) {
        dias = new Map();
        por.set(k, dias);
      }
      const c = dias.get(fecha) || { cod: 0, noCod: 0, ups: 0 };
      c.cod += 1;
      dias.set(fecha, c);
    });
    return { porOficina: por, sinCapacidad: sin };
  }, [base, capPorOficina, tipo]);

  // Detalle diario de cada oficina evaluada.
  const diasPorOficina = useMemo(() => {
    const out = new Map<string, DiaOficina[]>();
    porOficina.forEach((dias, k) => {
      const cap = capPorOficina.get(k)!.cap;
      out.set(
        k,
        Array.from(dias.entries())
          .map(([fecha, c]) => armarDia(fecha, c, cap))
          .sort((a, b) => a.fecha.localeCompare(b.fecha))
      );
    });
    return out;
  }, [porOficina, capPorOficina]);

  const resumen: ResumenOficina[] = useMemo(() => {
    const filas: ResumenOficina[] = [];
    diasPorOficina.forEach((dias, k) => {
      const info = capPorOficina.get(k)!;
      const recibidas = dias.reduce((s, d) => s + d.total, 0);
      const evaluados = dias.filter((d) => !d.domingo);
      const excedidos = evaluados.filter((d) => d.excedido);
      const pico = dias.reduce((m, d) => (d.total > m.total ? d : m), dias[0]);
      // % del día pico: el mismo día del pico, no el mejor % de otro día.
      const picoPct = pico && !pico.domingo && pico.capTotal > 0 ? pico.usoPct : null;
      const diaMaxPct = evaluados.reduce<DiaOficina | null>(
        (m, d) => (d.usoPct !== null && (m === null || d.usoPct > (m.usoPct ?? 0)) ? d : m),
        null
      );
      filas.push({
        oficina: info.oficina,
        region: info.region,
        capDia: info.cap.cod,
        capCod: info.cap.cod,
        capCodSab: info.cap.codSab,
        capNoCod: 0,
        capUps: 0,
        recibidas,
        dias: dias.length,
        promedio: dias.length ? recibidas / dias.length : 0,
        pico: pico?.total || 0,
        fechaPico: pico?.fecha || '',
        picoPct,
        maxPct: diaMaxPct?.usoPct ?? null,
        fechaMaxPct: diaMaxPct?.fecha || '',
        diasExcedidos: excedidos.length,
        pctDiasExcedidos: evaluados.length ? (excedidos.length / evaluados.length) * 100 : 0,
        excedente: excedidos.reduce((s, d) => s + d.excedente, 0),
        diasCodExcedido: evaluados.filter((d) => d.excedido).length,
      });
    });
    return filas;
  }, [diasPorOficina, capPorOficina]);

  const regiones = useMemo(() => Array.from(new Set(resumen.map((r) => r.region))).sort(), [resumen]);

  const resumenFiltrado = useMemo(
    () =>
      resumen.filter(
        (r) => (region === 'TODAS' || r.region === region) && (!soloExcedidas || r.diasExcedidos > 0)
      ),
    [resumen, region, soloExcedidas]
  );

  const { sorted, sortKey, sortDir, requestSort } = useSortableTable<ResumenOficina>(
    resumenFiltrado,
    (r, key) => {
      if (key === 'oficina') return r.oficina;
      if (key === 'region') return r.region;
      if (key === 'picoPct') return r.picoPct ?? -1;
      if (key === 'maxPct') return r.maxPct ?? -1;
      return (r as unknown as Record<string, number>)[key] ?? 0;
    },
    'diasExcedidos',
    'desc'
  );

  // Serie a graficar: una oficina o la red completa (suma de las oficinas
  // del filtro de región).
  const oficinaSel = resumenFiltrado.find((r) => r.oficina === seleccion) ? seleccion : TODAS;
  const diasSel: DiaOficina[] = useMemo(() => {
    if (oficinaSel !== TODAS) return diasPorOficina.get(normalizarClave(oficinaSel)) || [];
    const acumulado = new Map<string, Conteo>();
    let capRed: CapCod = { ...capVacia };
    resumenFiltrado.forEach((r) => {
      capRed = { cod: capRed.cod + r.capCod, codSab: capRed.codSab + r.capCodSab };
      (diasPorOficina.get(normalizarClave(r.oficina)) || []).forEach((d) => {
        const c = acumulado.get(d.fecha) || { cod: 0, noCod: 0, ups: 0 };
        c.cod += d.cod;
        c.noCod += d.noCod;
        c.ups += d.ups;
        acumulado.set(d.fecha, c);
      });
    });
    return Array.from(acumulado.entries())
      .map(([fecha, c]) => armarDia(fecha, c, capRed))
      .sort((a, b) => a.fecha.localeCompare(b.fecha));
  }, [oficinaSel, diasPorOficina, resumenFiltrado]);

  const kpis = useMemo(() => {
    const conExceso = resumen.filter((r) => r.diasExcedidos > 0);
    const diasOficinaExcedidos = resumen.reduce((s, r) => s + r.diasExcedidos, 0);
    const peor = resumen.reduce<ResumenOficina | null>(
      (m, r) => (r.maxPct !== null && (!m || (m.maxPct ?? 0) < r.maxPct) ? r : m),
      null
    );
    const sinCap = Array.from(sinCapacidad.values()).reduce((s, n) => s + n, 0);
    return { evaluadas: resumen.length, conExceso: conExceso.length, diasOficinaExcedidos, peor, sinCap };
  }, [resumen, sinCapacidad]);

  // Capacidad de la serie graficada (una oficina, o la suma de las del filtro).
  const capSel: CapCod = useMemo(() => {
    if (oficinaSel !== TODAS) return capPorOficina.get(normalizarClave(oficinaSel))?.cap || capVacia;
    return resumenFiltrado.reduce<CapCod>(
      (a, r) => ({ cod: a.cod + r.capCod, codSab: a.codSab + r.capCodSab }),
      { ...capVacia }
    );
  }, [oficinaSel, capPorOficina, resumenFiltrado]);

  // Calendario COMPLETO del rango (también días sin recibo) para que se vea el
  // patrón semanal de la capacidad: lun–vie = día normal, sáb = columna
  // sábado del archivo, domingo = sin capacidad (la línea se corta).
  const datosGrafica = useMemo(() => {
    if (!diasSel.length) return [];
    const porFecha = new Map(diasSel.map((d) => [d.fecha, d]));
    const [a0, m0, d0] = diasSel[0].fecha.split('-').map(Number);
    const fin = diasSel[diasSel.length - 1].fecha;
    const filas: Array<DiaOficina & { label: string; capacidad: number | null }> = [];
    for (let t = Date.UTC(a0, m0 - 1, d0); ; t += 86400000) {
      const f = new Date(t).toISOString().slice(0, 10);
      if (f > fin) break;
      const d = porFecha.get(f) || armarDia(f, { cod: 0, noCod: 0, ups: 0 }, capSel);
      filas.push({
        ...d,
        label: `${NOMBRE_DIA[diaSemana(f)]} ${fechaCorta(f)}`,
        capacidad: d.domingo ? null : d.capTotal,
      });
    }
    return filas;
  }, [diasSel, capSel]);

  const columnasResumen = [
    { header: 'Región', value: (r: ResumenOficina) => r.region },
    { header: 'Oficina Destino', value: (r: ResumenOficina) => r.oficina },
    { header: 'Capacidad COD diaria', value: (r: ResumenOficina) => Math.round(r.capDia * 10) / 10 },
    { header: 'Recibidas', value: (r: ResumenOficina) => r.recibidas },
    { header: 'Días con recibo', value: (r: ResumenOficina) => r.dias },
    { header: 'Promedio diario', value: (r: ResumenOficina) => Math.round(r.promedio * 10) / 10 },
    { header: 'Pico', value: (r: ResumenOficina) => r.pico },
    { header: 'Fecha pico', value: (r: ResumenOficina) => r.fechaPico },
    { header: 'Pico % cap. (del día pico)', value: (r: ResumenOficina) => (r.picoPct === null ? '' : `${r.picoPct.toFixed(0)}%`) },
    { header: 'Mayor % de uso', value: (r: ResumenOficina) => (r.maxPct === null ? '' : `${r.maxPct.toFixed(0)}%`) },
    { header: 'Fecha mayor % de uso', value: (r: ResumenOficina) => (r.fechaMaxPct ? fechaLarga(r.fechaMaxPct) : '') },
    { header: 'Días excedidos', value: (r: ResumenOficina) => r.diasExcedidos },
    { header: '% días excedidos', value: (r: ResumenOficina) => `${r.pctDiasExcedidos.toFixed(0)}%` },
    { header: 'Guías sobre capacidad', value: (r: ResumenOficina) => Math.round(r.excedente) },
  ];
  const columnasDetalle = [
    { header: 'Fecha', value: (d: DiaOficina) => fechaLarga(d.fecha) },
    { header: 'Guías COD recibidas', value: (d: DiaOficina) => d.cod },
    { header: 'Capacidad COD', value: (d: DiaOficina) => Math.round(d.capTotal * 10) / 10 },
    { header: '% de uso', value: (d: DiaOficina) => (d.usoPct === null ? 'Sin capacidad' : `${d.usoPct.toFixed(0)}%`) },
    {
      header: 'Estatus',
      value: (d: DiaOficina) =>
        d.domingo ? 'Domingo (no se evalúa)' : d.excedido ? 'SOBREPASA' : 'OK',
    },
  ];

  const etiquetaTodas = region === 'TODAS' ? (tipo === 'oficinas' ? 'Todas las oficinas' : 'Todos los concesionarios') : `Región ${region}`;
  const nombreSel = oficinaSel === TODAS ? etiquetaTodas : oficinaSel;
  const diasSelExcedidos = diasSel.filter((d) => d.excedido);
  const sinCapLista = Array.from(sinCapacidad.entries()).sort((a, b) => b[1] - a[1]);

  return (
    <div className="p-4 space-y-4" data-testid="capacidad-panel">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <KpiCard
          title="Oficinas evaluadas"
          value={kpis.evaluadas.toLocaleString('es-MX')}
          subtitle={`${tipo === 'oficinas' ? 'Oficinas' : 'Concesionarios'} con capacidad COD · ${n0(resumen.reduce((t, r) => t + r.recibidas, 0))} guía(s) COD recibidas · originales`}
          accentColor="#1E3A8A"
        />
        <KpiCard
          title="Oficinas que sobrepasan"
          value={kpis.conExceso.toLocaleString('es-MX')}
          subtitle="Al menos un día con COD recibido > capacidad COD"
          accentColor={kpis.conExceso ? '#DC2626' : '#0B9B67'}
        />
        <KpiCard
          title="Días-oficina excedidos"
          value={kpis.diasOficinaExcedidos.toLocaleString('es-MX')}
          subtitle="Suma de días en que cada oficina rebasó su capacidad"
          accentColor="#B45309"
        />
        <KpiCard
          title="Mayor % de uso"
          value={kpis.peor?.maxPct != null ? `${kpis.peor.maxPct.toFixed(0)}%` : '—'}
          subtitle={kpis.peor ? `${kpis.peor.oficina} · ${fechaLarga(kpis.peor.fechaMaxPct)}` : 'Sin datos'}
          accentColor="#7C3AED"
        />
      </div>

      <div className="bg-white rounded-lg border border-[var(--vg-border)] p-4">
        <div className="flex items-center justify-between flex-wrap gap-2 mb-2">
          <div className="font-bold text-[12.5px]">Capacidad COD vs. Recibido Oficina — por {tipo === 'oficinas' ? 'oficina' : 'concesionario'} destino</div>
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex gap-1 bg-[var(--vg-bg)] p-1 rounded-md" data-testid="selector-tipo">
              {(['oficinas', 'concesionarios'] as Tipo[]).map((t) => (
                <button
                  key={t}
                  onClick={() => {
                    setTipo(t);
                    setRegion('TODAS');
                    setSeleccion(TODAS);
                  }}
                  className={`text-[11.5px] font-semibold px-3 py-1 rounded ${tipo === t ? 'bg-white shadow-sm text-[var(--vg-blue)]' : 'text-[var(--vg-text2)]'}`}
                >
                  {t === 'oficinas' ? 'Oficinas' : 'Concesionarios'}
                </button>
              ))}
            </div>
            <select
              value={region}
              onChange={(e) => setRegion(e.target.value)}
              className="text-[11.5px] border border-[var(--vg-border)] rounded px-2 py-1 bg-white"
              title="Filtrar por región"
            >
              <option value="TODAS">Todas las regiones</option>
              {regiones.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
            <label className="text-[11.5px] flex items-center gap-1 cursor-pointer">
              <input type="checkbox" checked={soloExcedidas} onChange={(e) => setSoloExcedidas(e.target.checked)} />
              Solo con sobrepaso
            </label>
            <button
              onClick={() => exportToExcel(sorted, columnasResumen, 'Capacidad por oficina')}
              className="text-[11.5px] font-semibold px-3 py-1 rounded border border-[var(--vg-border)] bg-white"
            >
              Excel
            </button>
            <button
              onClick={() => exportToPDF(sorted, columnasResumen, 'Capacidad vs Recibido Oficina')}
              className="text-[11.5px] font-semibold px-3 py-1 rounded border border-[var(--vg-border)] bg-white"
            >
              PDF
            </button>
          </div>
        </div>
        <div className="text-[11px] text-[var(--vg-text2)] mb-2">
          Solo guías originales <b>COD</b> (con monto COD) por <b>Recibido Oficina</b>, contra la capacidad COD diaria. Lun–Vie capacidad normal, sábado ½, domingo sin capacidad (no se evalúa). Toca una fila para ver su detalle diario.
        </div>
        <div className="overflow-auto max-h-[420px]">
          <table className="w-full text-[11.5px]">
            <thead>
              <tr>
                <SortableTh label="Oficina Destino" sortKey="oficina" currentKey={sortKey} currentDir={sortDir} onSort={requestSort} />
                <SortableTh label="Región" sortKey="region" currentKey={sortKey} currentDir={sortDir} onSort={requestSort} />
                <SortableTh label="Cap. COD diaria" sortKey="capDia" currentKey={sortKey} currentDir={sortDir} onSort={requestSort} />
                <SortableTh label="Recibidas" sortKey="recibidas" currentKey={sortKey} currentDir={sortDir} onSort={requestSort} />
                <SortableTh label="Prom. diario" sortKey="promedio" currentKey={sortKey} currentDir={sortDir} onSort={requestSort} />
                <SortableTh label="Pico" sortKey="pico" currentKey={sortKey} currentDir={sortDir} onSort={requestSort} />
                <SortableTh label="Pico % cap." sortKey="picoPct" currentKey={sortKey} currentDir={sortDir} onSort={requestSort} />
                <SortableTh label="Mayor % de uso" sortKey="maxPct" currentKey={sortKey} currentDir={sortDir} onSort={requestSort} />
                <SortableTh label="Días excedidos" sortKey="diasExcedidos" currentKey={sortKey} currentDir={sortDir} onSort={requestSort} />
                <SortableTh label="% días" sortKey="pctDiasExcedidos" currentKey={sortKey} currentDir={sortDir} onSort={requestSort} />
                <SortableTh label="Guías sobre cap." sortKey="excedente" currentKey={sortKey} currentDir={sortDir} onSort={requestSort} />
              </tr>
            </thead>
            <tbody>
              {sorted.map((r) => (
                <tr
                  key={r.oficina}
                  data-testid="fila-capacidad"
                  onClick={() => setSeleccion(r.oficina)}
                  className={`cursor-pointer hover:bg-[var(--vg-bg)] ${oficinaSel === r.oficina ? 'bg-blue-50' : ''}`}
                >
                  <td className="font-semibold">{r.oficina}</td>
                  <td>{r.region}</td>
                  <td>{n1(r.capDia)}</td>
                  <td>{n0(r.recibidas)}</td>
                  <td>{n1(r.promedio)}</td>
                  <td>
                    {n0(r.pico)} <span className="text-[var(--vg-text2)]">({fechaCorta(r.fechaPico)})</span>
                  </td>
                  <td style={{ color: (r.picoPct ?? 0) > 100 ? COLOR_CAPACIDAD : undefined, fontWeight: (r.picoPct ?? 0) > 100 ? 700 : 400 }}>
                    {r.picoPct === null ? '—' : `${r.picoPct.toFixed(0)}%`}
                  </td>
                  <td style={{ color: (r.maxPct ?? 0) > 100 ? COLOR_CAPACIDAD : undefined }}>
                    {r.maxPct === null ? (
                      '—'
                    ) : (
                      <>
                        {r.maxPct.toFixed(0)}% <span className="text-[var(--vg-text2)]">({fechaLarga(r.fechaMaxPct)})</span>
                      </>
                    )}
                  </td>
                  <td style={{ color: r.diasExcedidos ? COLOR_CAPACIDAD : undefined, fontWeight: r.diasExcedidos ? 700 : 400 }}>
                    {r.diasExcedidos}
                  </td>
                  <td>{r.pctDiasExcedidos.toFixed(0)}%</td>
                  <td>{n0(r.excedente)}</td>
                </tr>
              ))}
              {sorted.length === 0 && (
                <tr>
                  <td colSpan={11} className="text-center py-4 text-[var(--vg-text2)]">
                    Sin guías COD con Recibido Oficina para las oficinas con capacidad definida.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {sinCapLista.length > 0 && (
          <div className="text-[11px] text-[var(--vg-text2)] mt-2" data-testid="sin-capacidad">
            Sin capacidad definida (no evaluadas): {sinCapLista.map(([o, n]) => `${o} (${n0(n)})`).join(' · ')}
          </div>
        )}
      </div>

      <div className="bg-white rounded-lg border border-[var(--vg-border)] p-4">
        <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
          <div className="font-bold text-[12.5px]">
            Recibido por día vs. capacidad — {nombreSel}
            {diasSel.length > 0 && (
              <span className="font-normal text-[var(--vg-text2)]">
                {' '}
                · {diasSelExcedidos.length} día(s) sobrepasan de {diasSel.filter((d) => !d.domingo).length}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <select
              value={oficinaSel}
              onChange={(e) => setSeleccion(e.target.value)}
              className="text-[11.5px] border border-[var(--vg-border)] rounded px-2 py-1 bg-white"
            >
              <option value={TODAS}>{etiquetaTodas}</option>
              {resumenFiltrado
                .slice()
                .sort((a, b) => a.oficina.localeCompare(b.oficina))
                .map((r) => (
                  <option key={r.oficina} value={r.oficina}>
                    {r.oficina}
                  </option>
                ))}
            </select>
            <button
              onClick={() => exportToExcel(diasSel, columnasDetalle, 'Detalle diario')}
              className="text-[11.5px] font-semibold px-3 py-1 rounded border border-[var(--vg-border)] bg-white"
            >
              Excel
            </button>
          </div>
        </div>
        {datosGrafica.length === 0 ? (
          <div className="text-center py-8 text-[var(--vg-text2)] text-[12px]">Sin datos para graficar.</div>
        ) : (
          <div style={{ width: '100%', height: 320 }} data-testid="grafica-capacidad">
            <ResponsiveContainer>
              <ComposedChart data={datosGrafica} margin={{ top: 8, right: 16, left: 0, bottom: 24 }}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="label" tick={{ fontSize: 9 }} interval={0} angle={-60} textAnchor="end" height={60} />
                <YAxis tick={{ fontSize: 10 }} allowDecimals={false} />
                <Tooltip />
                <Legend />
                {CLASES.map((c) => (
                  <Bar key={c.key} dataKey={c.key} name={c.label} stackId="rec" fill={c.color} />
                ))}
                <Line
                  type="linear"
                  dataKey="capacidad"
                  name="Capacidad COD"
                  stroke={COLOR_CAPACIDAD}
                  strokeWidth={2}
                  dot={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}

        <div className="overflow-auto max-h-[360px] mt-3">
          <table className="w-full text-[11.5px]" data-testid="detalle-diario">
            <thead>
              <tr>
                <th className="text-left">Fecha</th>
                <th>COD recibidas / cap.</th>
                <th>% uso</th>
                <th>Estatus</th>
              </tr>
            </thead>
            <tbody>
              {diasSel
                .slice()
                .sort((a, b) => b.fecha.localeCompare(a.fecha))
                .map((d) => (
                  <tr key={d.fecha} className={d.excedido ? 'bg-red-50' : ''}>
                    <td>{fechaLarga(d.fecha)}</td>
                    <td className="font-semibold">
                      {d.total} / {n0(d.capTotal)}
                    </td>
                    <td>{d.usoPct === null ? '—' : `${d.usoPct.toFixed(0)}%`}</td>
                    <td>
                      {d.domingo ? (
                        <span className="text-[var(--vg-text2)]">Domingo · no se evalúa</span>
                      ) : d.excedido ? (
                        <span className="text-red-600 font-bold">SOBREPASA (+{n0(d.excedente)})</span>
                      ) : (
                        <span className="text-green-700">OK</span>
                      )}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
