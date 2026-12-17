'use client';

import { useMemo, useState } from 'react';
import { Guia } from '@/lib/types';
import { esGuiaOriginal, isEntregada, getExcepciones, obtenerRegionGeografica, tipoDeOficina, normalizarClave } from '@/lib/business-logic';
import { exportToExcel } from '@/lib/export';
import { useSortableTable } from '@/lib/useSortableTable';
import SortableTh from '@/components/SortableTh';
import KpiCard from '@/components/KpiCard';

// ============================================================
// Entregas por intento
// Sobre las guías ORIGINALES con estado ENTREGADA, el número de intentos se
// deduce de las excepciones de la cadena (Excepcion_1..5), cada una = un
// intento fallido previo a la entrega:
//   · 1er intento  → ENTREGADA con 0 excepciones
//   · 2º intento   → ENTREGADA con 1 excepción
//   · 3er intento  → ENTREGADA con 2 excepciones
//   · 4+ intentos  → ENTREGADA con 3 o más excepciones (más de 3 intentos)
// ============================================================

type Vista = 'cliente' | 'oficina' | 'entidad' | 'region';
// Oficinas propias vs concesionarios (catálogo de regiones de VIGIA).
type Tipo = 'oficinas' | 'concesionarios' | 'todos';
const ETIQUETA_TIPO: Record<Tipo, string> = { oficinas: 'Oficinas', concesionarios: 'Concesionarios', todos: 'Todos' };
const ETIQUETA: Record<Vista, string> = { cliente: 'Cliente', oficina: 'Oficina Destino', entidad: 'Entidad', region: 'Región' };
const COLOR_1 = '#0B9B67';
const COLOR_2 = '#1E3A8A';
const COLOR_3 = '#B45309';
const COLOR_4 = '#DC2626';

// Excepciones que NO cuentan como intento fallido (p.ej. fallas del sistema u
// operación propia, no atribuibles al cliente/destinatario). Por ahora vacío:
// cuentan TODAS las excepciones. Para excluir una, agrégala aquí (mayúsculas,
// con o sin acentos), p.ej. ['PERDIDA DE CONEXION'].
const EXCEPCIONES_QUE_NO_CUENTAN: string[] = [];
const EXCLUIDAS = new Set(EXCEPCIONES_QUE_NO_CUENTAN.map((e) => normalizarClave(e)));

export function intentosDe(g: Pick<Guia, 'excepcion_1' | 'excepcion_2' | 'excepcion_3' | 'excepcion_4' | 'excepcion_5'>): number {
  return getExcepciones(g).filter((e) => !EXCLUIDAS.has(normalizarClave(e))).length + 1;
}

interface Conteo {
  entregadas: number;
  i1: number;
  i2: number;
  i3: number;
  i4: number; // 4 o más intentos
}
const vacio = (): Conteo => ({ entregadas: 0, i1: 0, i2: 0, i3: 0, i4: 0 });
function sumar(c: Conteo, g: Guia) {
  const n = intentosDe(g);
  c.entregadas += 1;
  if (n <= 1) c.i1 += 1;
  else if (n === 2) c.i2 += 1;
  else if (n === 3) c.i3 += 1;
  else c.i4 += 1;
}
const pct = (n: number, total: number) => (total ? (n / total) * 100 : 0);
const pctTxt = (n: number, total: number) => `${pct(n, total).toFixed(1)}%`;

interface Fila extends Conteo {
  key: string;
}

export default function EntregasPorIntentoSection({ guias }: { guias: Guia[] }) {
  const [vista, setVista] = useState<Vista>('oficina');
  const [tipo, setTipo] = useState<Tipo>('oficinas');

  const entregadas = useMemo(
    () =>
      guias.filter(
        (g) =>
          esGuiaOriginal(g) &&
          isEntregada(g.estado_guia) &&
          (tipo === 'todos' || (tipoDeOficina(g.oficina_destino) === 'Concesionario') === (tipo === 'concesionarios'))
      ),
    [guias, tipo]
  );

  const total = useMemo(() => {
    const c = vacio();
    entregadas.forEach((g) => sumar(c, g));
    return c;
  }, [entregadas]);

  const filas: Fila[] = useMemo(() => {
    const campo = (g: Guia): string => {
      const v =
        vista === 'cliente'
          ? g.cliente
          : vista === 'oficina'
            ? g.oficina_destino
            : vista === 'entidad'
              ? g.entidad_destinatario
              : obtenerRegionGeografica(g.oficina_destino);
      return (v || '').trim() || 'SIN DATO';
    };
    const grupos = new Map<string, Conteo>();
    entregadas.forEach((g) => {
      const k = campo(g);
      let c = grupos.get(k);
      if (!c) {
        c = vacio();
        grupos.set(k, c);
      }
      sumar(c, g);
    });
    return Array.from(grupos.entries()).map(([key, c]) => ({ key, ...c }));
  }, [entregadas, vista]);

  const { sorted, sortKey, sortDir, requestSort } = useSortableTable<Fila>(
    filas,
    (f, key) => {
      if (key === 'key') return f.key;
      if (key === 'pct1') return pct(f.i1, f.entregadas);
      if (key === 'pct4') return pct(f.i4, f.entregadas);
      return (f as unknown as Record<string, number>)[key] ?? 0;
    },
    'entregadas',
    'desc'
  );

  const columnasExport = [
    { header: ETIQUETA[vista], value: (f: Fila) => f.key },
    { header: 'Entregadas', value: (f: Fila) => f.entregadas },
    { header: '1er intento', value: (f: Fila) => f.i1 },
    { header: '% 1er intento', value: (f: Fila) => pctTxt(f.i1, f.entregadas) },
    { header: '2º intento', value: (f: Fila) => f.i2 },
    { header: '% 2º intento', value: (f: Fila) => pctTxt(f.i2, f.entregadas) },
    { header: '3er intento', value: (f: Fila) => f.i3 },
    { header: '% 3er intento', value: (f: Fila) => pctTxt(f.i3, f.entregadas) },
    { header: 'Más de 3 intentos', value: (f: Fila) => f.i4 },
    { header: '% más de 3 intentos', value: (f: Fila) => pctTxt(f.i4, f.entregadas) },
  ];

  return (
    <div className="bg-white rounded-lg border border-[var(--vg-border)] p-4" data-testid="entregas-por-intento">
      <div className="flex items-center justify-between flex-wrap gap-2 mb-1">
        <div className="font-bold text-[12.5px]">Entregas por intento — {ETIQUETA_TIPO[tipo]}</div>
        <div className="flex items-center gap-2">
        <div className="flex gap-1 bg-[var(--vg-bg)] p-1 rounded-md" data-testid="selector-tipo-intentos">
          {(['oficinas', 'concesionarios', 'todos'] as Tipo[]).map((t) => (
            <button
              key={t}
              onClick={() => setTipo(t)}
              className={`text-[11px] font-semibold px-2.5 py-1 rounded ${tipo === t ? 'bg-white shadow-sm text-[var(--vg-blue)]' : 'text-[var(--vg-text2)]'}`}
            >
              {ETIQUETA_TIPO[t]}
            </button>
          ))}
        </div>
        <button
          onClick={() => exportToExcel(sorted, columnasExport, `Intentos ${ETIQUETA_TIPO[tipo]}`)}
          className="text-[11.5px] font-semibold px-3 py-1 rounded border border-[var(--vg-border)] bg-white"
        >
          Excel
        </button>
        </div>
      </div>
      <div className="text-[10.5px] text-[var(--vg-text2)] mb-3">
        Guías originales ENTREGADAS · 1er intento = sin excepciones en la cadena · 2º = 1 excepción · 3er = 2 excepciones · más de 3
        = 3 o más excepciones · {total.entregadas.toLocaleString('es-MX')} entregadas
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
        <KpiCard
          title="1er intento"
          value={total.i1.toLocaleString('es-MX')}
          subtitle={`${pctTxt(total.i1, total.entregadas)} de las entregadas · sin excepciones`}
          accentColor={COLOR_1}
        />
        <KpiCard
          title="2º intento"
          value={total.i2.toLocaleString('es-MX')}
          subtitle={`${pctTxt(total.i2, total.entregadas)} de las entregadas · 1 excepción`}
          accentColor={COLOR_2}
        />
        <KpiCard
          title="3er intento"
          value={total.i3.toLocaleString('es-MX')}
          subtitle={`${pctTxt(total.i3, total.entregadas)} de las entregadas · 2 excepciones`}
          accentColor={COLOR_3}
        />
        <KpiCard
          title="Más de 3 intentos"
          value={total.i4.toLocaleString('es-MX')}
          subtitle={`${pctTxt(total.i4, total.entregadas)} de las entregadas · 3+ excepciones`}
          accentColor={COLOR_4}
        />
      </div>

      <div className="flex items-center justify-between flex-wrap gap-2 mb-2">
        <div className="text-[11.5px] font-semibold">Por {ETIQUETA[vista]}</div>
        <div className="flex gap-1 bg-[var(--vg-bg)] p-1 rounded-md">
          {(['cliente', 'oficina', 'entidad', 'region'] as Vista[]).map((v) => (
            <button
              key={v}
              onClick={() => setVista(v)}
              className={`text-[11px] font-semibold px-2.5 py-1 rounded ${vista === v ? 'bg-white shadow-sm text-[var(--vg-blue)]' : 'text-[var(--vg-text2)]'}`}
            >
              {ETIQUETA[v]}
            </button>
          ))}
        </div>
      </div>

      <div className="overflow-auto max-h-[420px]">
        <table className="w-full text-[11.5px]">
          <thead>
            <tr>
              <SortableTh label={ETIQUETA[vista]} sortKey="key" currentKey={sortKey} currentDir={sortDir} onSort={requestSort} />
              <SortableTh label="Entregadas" sortKey="entregadas" currentKey={sortKey} currentDir={sortDir} onSort={requestSort} />
              <SortableTh label="1er intento" sortKey="i1" currentKey={sortKey} currentDir={sortDir} onSort={requestSort} />
              <SortableTh label="% 1er" sortKey="pct1" currentKey={sortKey} currentDir={sortDir} onSort={requestSort} />
              <SortableTh label="2º intento" sortKey="i2" currentKey={sortKey} currentDir={sortDir} onSort={requestSort} />
              <SortableTh label="3er intento" sortKey="i3" currentKey={sortKey} currentDir={sortDir} onSort={requestSort} />
              <SortableTh label="Más de 3" sortKey="i4" currentKey={sortKey} currentDir={sortDir} onSort={requestSort} />
              <SortableTh label="% más de 3" sortKey="pct4" currentKey={sortKey} currentDir={sortDir} onSort={requestSort} />
              <th className="text-left min-w-[140px]">Distribución</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((f) => (
              <tr key={f.key} data-testid="fila-intentos">
                <td className="font-semibold">{f.key}</td>
                <td>{f.entregadas.toLocaleString('es-MX')}</td>
                <td>{f.i1.toLocaleString('es-MX')}</td>
                <td>{pctTxt(f.i1, f.entregadas)}</td>
                <td>{f.i2.toLocaleString('es-MX')}</td>
                <td>{f.i3.toLocaleString('es-MX')}</td>
                <td style={{ color: f.i4 ? COLOR_4 : undefined, fontWeight: f.i4 ? 700 : 400 }}>{f.i4.toLocaleString('es-MX')}</td>
                <td style={{ color: f.i4 ? COLOR_4 : undefined }}>{pctTxt(f.i4, f.entregadas)}</td>
                <td>
                  <div className="flex h-2.5 rounded overflow-hidden bg-[var(--vg-bg)]" title="1er · 2º · 3er · más de 3">
                    <div style={{ width: `${pct(f.i1, f.entregadas)}%`, background: COLOR_1 }} />
                    <div style={{ width: `${pct(f.i2, f.entregadas)}%`, background: COLOR_2 }} />
                    <div style={{ width: `${pct(f.i3, f.entregadas)}%`, background: COLOR_3 }} />
                    <div style={{ width: `${pct(f.i4, f.entregadas)}%`, background: COLOR_4 }} />
                  </div>
                </td>
              </tr>
            ))}
            {sorted.length === 0 && (
              <tr>
                <td colSpan={9} className="text-center py-4 text-[var(--vg-text2)]">
                  Sin guías entregadas en este corte.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
