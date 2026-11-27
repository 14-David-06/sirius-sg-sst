// ══════════════════════════════════════════════════════════
// Hoja Excel del formato FT-SST-030 — Inspección de Condición de EPP
//
// La comparten las tres exportaciones de inspecciones EPP:
//   POST /api/inspecciones-epp/exportar        (datos que manda la pantalla)
//   GET  /api/inspecciones-epp/exportar        (una hoja por inspección)
//   GET  /api/inspecciones-epp/exportar/[id]   (una inspección, con firmas)
//
// Presentación según PRC-SST-001 v02 (src/lib/documentos).
// ══════════════════════════════════════════════════════════
import type ExcelJS from "exceljs";
import { ARGB, formatearFecha, formatearFechaHora } from "@/lib/documentos/estandar";
import { FORMATOS } from "@/lib/documentos/listadoMaestro";
import {
  EMU_POR_PX,
  FUENTE,
  aplicarMembrete,
  configurarHoja,
  estiloCelda,
  estiloEtiqueta,
  estiloValor,
  filaEncabezado,
  valorCelda,
} from "@/lib/documentos/excel";

export const FORMATO_INSPECCION_EPP = FORMATOS.INSPECCION_EPP;

export type CondicionEPP = "B" | "R" | "M" | "NA" | null;

export const CATEGORIAS_EPP = [
  { id: "casco", label: "Casco" },
  { id: "proteccion_auditiva", label: "Protección Auditiva" },
  { id: "proteccion_visual", label: "Protección Visual" },
  { id: "proteccion_respiratoria", label: "Protección Respiratoria" },
  { id: "ropa_trabajo", label: "Indumentaria" },
  { id: "guantes", label: "Guantes" },
  { id: "botas_seguridad", label: "Botas de Seguridad" },
  { id: "proteccion_caidas", label: "Protección de Caídas" },
  { id: "otros", label: "Otros" },
];

export interface FilaInspeccionEpp {
  nombre: string;
  condiciones: Record<string, CondicionEPP>;
  observaciones: string;
  /** Data URL de la firma del trabajador, si la hay. */
  firma?: string | null;
}

export interface DatosHojaInspeccionEpp {
  /** YYYY-MM-DD */
  fecha: string;
  inspector: string;
  consecutivo?: string;
  empleados: FilaInspeccionEpp[];
  /** Agrega la columna FIRMA (POST y [id]; el consolidado no trae firmas). */
  conFirma: boolean;
}

const COL_FIRMA_PX = 131; // 18 caracteres ≈ 18·7 + 5
const FIRMA_W = 110;
const FIRMA_H = 40;
const ALTO_FILA_FIRMA = 45; // pt

/** Valor visible de la condición y si es un resultado desfavorable. */
function condicion(c: CondicionEPP): { valor: string; desfavorable: boolean } {
  switch (c) {
    case "B":
      return { valor: "B", desfavorable: false };
    case "R":
      return { valor: "R", desfavorable: true };
    case "M":
      return { valor: "M", desfavorable: true };
    case "NA":
      return { valor: "N/A", desfavorable: false };
    default:
      return { valor: "—", desfavorable: false };
  }
}

/**
 * Arma la hoja completa: membrete, datos de la inspección, tabla por
 * trabajador, convenciones y configuración de impresión.
 */
export function construirHojaInspeccionEpp(
  wb: ExcelJS.Workbook,
  ws: ExcelJS.Worksheet,
  datos: DatosHojaInspeccionEpp
): void {
  const totalCols = datos.conFirma ? 13 : 12;
  const colObs = 12;
  const colFirma = 13;

  ws.columns = [
    { width: 5 },  // A: #
    { width: 26 }, // B: Empleado
    ...CATEGORIAS_EPP.map(() => ({ width: 10 })), // C–K
    { width: datos.conFirma ? 22 : 25 }, // L: Observaciones
    ...(datos.conFirma ? [{ width: 18 }] : []), // M: Firma
  ];

  // ── Membrete ──────────────────────────────────────────
  let row = aplicarMembrete(wb, ws, FORMATO_INSPECCION_EPP, {
    logo: [1, 2],
    titulo: [3, 10],
    datos: [11, totalCols],
  });

  // ── Datos de la inspección ────────────────────────────
  const par = (
    fila: number,
    etiqueta: [number, number],
    valor: [number, number],
    textoEtiqueta: string,
    textoValor: string | number | null | undefined
  ) => {
    ws.mergeCells(fila, etiqueta[0], fila, etiqueta[1]);
    ws.mergeCells(fila, valor[0], fila, valor[1]);
    ws.getCell(fila, etiqueta[0]).value = textoEtiqueta;
    for (let c = etiqueta[0]; c <= etiqueta[1]; c++) estiloEtiqueta(ws.getCell(fila, c));
    ws.getCell(fila, valor[0]).value = valorCelda(textoValor);
    for (let c = valor[0]; c <= valor[1]; c++) estiloValor(ws.getCell(fila, c));
    ws.getRow(fila).height = 22;
  };

  par(row, [1, 2], [3, 6], "FECHA DE INSPECCIÓN", formatearFecha(datos.fecha));
  par(row, [7, 9], [10, totalCols], "INSPECTOR / RESPONSABLE", datos.inspector);
  row++;
  if (datos.consecutivo) {
    par(row, [1, 2], [3, 6], "CONSECUTIVO", datos.consecutivo);
    par(row, [7, 9], [10, totalCols], "TRABAJADORES INSPECCIONADOS", datos.empleados.length);
    row++;
  }

  ws.getRow(row).height = 8;
  row++;

  // ── Encabezado de la tabla ────────────────────────────
  const filaCabecera = row;
  const headers = [
    "#",
    "Empleado",
    ...CATEGORIAS_EPP.map((c) => c.label),
    "Observaciones",
    ...(datos.conFirma ? ["Firma"] : []),
  ];
  headers.forEach((text, idx) => {
    ws.getCell(row, idx + 1).value = text;
  });
  filaEncabezado(ws, row, 1, totalCols, { alto: 36, tamano: 9 });
  row++;

  // ── Filas por trabajador ──────────────────────────────
  datos.empleados.forEach((emp, idx) => {
    const tieneFirma = datos.conFirma && !!emp.firma;
    ws.getRow(row).height = tieneFirma ? ALTO_FILA_FIRMA : 22;

    const num = ws.getCell(row, 1);
    num.value = idx + 1;
    estiloCelda(num, idx, { horizontal: "center", tamano: 9 });

    const nombre = ws.getCell(row, 2);
    nombre.value = valorCelda(emp.nombre);
    estiloCelda(nombre, idx, { tamano: 9 });

    CATEGORIAS_EPP.forEach((cat, catIdx) => {
      const { valor, desfavorable } = condicion(emp.condiciones[cat.id] ?? null);
      const cell = ws.getCell(row, catIdx + 3);
      cell.value = valor;
      estiloCelda(cell, idx, { horizontal: "center", negrita: desfavorable, tamano: 9 });
    });

    const obs = ws.getCell(row, colObs);
    obs.value = valorCelda(emp.observaciones);
    estiloCelda(obs, idx, { tamano: 9 });

    if (datos.conFirma) {
      const firmaCell = ws.getCell(row, colFirma);
      firmaCell.value = "—";
      if (emp.firma) {
        try {
          const base64Data = emp.firma.replace(/^data:image\/png;base64,/, "");
          const imageId = wb.addImage({ base64: base64Data, extension: "png" });
          const altoPx = (ALTO_FILA_FIRMA * 4) / 3;
          ws.addImage(imageId, {
            tl: {
              nativeCol: colFirma - 1,
              nativeColOff: Math.round(((COL_FIRMA_PX - FIRMA_W) / 2) * EMU_POR_PX),
              nativeRow: row - 1,
              nativeRowOff: Math.round(((altoPx - FIRMA_H) / 2) * EMU_POR_PX),
            } as unknown as ExcelJS.Anchor,
            ext: { width: FIRMA_W, height: FIRMA_H },
            editAs: "oneCell",
          });
          firmaCell.value = "";
        } catch {
          firmaCell.value = "Firmado";
        }
      }
      estiloCelda(firmaCell, idx, { horizontal: "center", tamano: 9 });
    }

    row++;
  });

  // ── Convenciones ──────────────────────────────────────
  row++;
  ws.mergeCells(row, 1, row, totalCols);
  const leyenda = ws.getCell(row, 1);
  leyenda.value = {
    richText: [
      { text: "Convenciones:  ", font: { name: FUENTE, size: 9, bold: true, color: { argb: ARGB.NAVY } } },
      {
        text: "B = Bueno   ·   R = Regular   ·   M = Malo   ·   N/A = No aplica   ·   — = Sin registro",
        font: { name: FUENTE, size: 9, color: { argb: ARGB.NAVY } },
      },
    ],
  };
  leyenda.font = { name: FUENTE, size: 9, color: { argb: ARGB.NAVY } };
  leyenda.alignment = { horizontal: "left", vertical: "middle" };
  ws.getRow(row).height = 20;

  row++;
  ws.mergeCells(row, 1, row, totalCols);
  const generado = ws.getCell(row, 1);
  generado.value = `Generado el ${formatearFechaHora(new Date())} · Sistema SG-SST Sirius`;
  generado.font = { name: FUENTE, size: 8, italic: true, color: { argb: ARGB.GRIS_AUXILIAR } };
  generado.alignment = { horizontal: "left", vertical: "middle" };

  // ── Impresión ─────────────────────────────────────────
  // El membrete, los datos y el encabezado de la tabla se repiten en cada hoja.
  configurarHoja(ws, { orientacion: "landscape", filasRepetir: `1:${filaCabecera}` });
  ws.pageSetup.printArea = `A1:${ws.getColumn(totalCols).letter}${row}`;
}
