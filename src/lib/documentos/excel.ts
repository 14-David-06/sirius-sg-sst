// ══════════════════════════════════════════════════════════
// Membrete, pie y estilos institucionales para Excel (ExcelJS)
//
// La misma plantilla V02 del PRC-SST-001 que `pdf.ts`, llevada a una hoja:
//
//   fila 1  │ logo │ Formato · SG-SST          │ CÓDIGO   FT-SST-021 │
//   fila 2  │      │ Registro de Asistencia    │ VERSIÓN  01         │
//   fila 3  │      │                           │ FECHA    02/10/2023 │
//           └──────┴───────────────────────────┴─────────────────────┘
//
// Excel no puede escribir el número de página dentro de una celda: la
// numeración «1 / 6» y la leyenda de documento controlado van en el pie de
// impresión (`configurarHoja`), que es donde las ubica la plantilla.
//
// Uso:
//   const wb = new ExcelJS.Workbook();
//   const ws = wb.addWorksheet("Asistencia");
//   ws.columns = [...];
//   let fila = aplicarMembrete(wb, ws, FORMATOS.ASISTENCIA,
//     { logo: [1, 2], titulo: [3, 6], datos: [7, 8] });
//   configurarHoja(ws, { orientacion: "landscape", filasRepetir: "1:3" });
// ══════════════════════════════════════════════════════════
import type ExcelJS from "exceljs";
import fs from "fs";
import path from "path";
import { ARGB, LEYENDA_DOCUMENTO_CONTROLADO, SIN_DATO } from "./estandar";
import { lineaTipoProceso, type FormatoControlado } from "./listadoMaestro";

/** Arial: fuente base del PRC-SST-001 §7.2. */
export const FUENTE = "Arial";

/** EMU (unidad interna de Office) por píxel a 96 ppp. */
export const EMU_POR_PX = 9525;

const LINEA_GRIS: Partial<ExcelJS.Border> = {
  style: "thin",
  color: { argb: ARGB.GRIS_CLARO },
};

/** Bordes de tabla #DCE3EB en los cuatro lados. */
export const BORDE: Partial<ExcelJS.Borders> = {
  top: LINEA_GRIS,
  left: LINEA_GRIS,
  bottom: LINEA_GRIS,
  right: LINEA_GRIS,
};

function relleno(argb: string): ExcelJS.Fill {
  return { type: "pattern", pattern: "solid", fgColor: { argb } };
}

// ── Logo ─────────────────────────────────────────────────

const logosPorLibro = new WeakMap<ExcelJS.Workbook, number | null>();

/** Registra el logo de la plantilla V02 en el libro (una vez) y devuelve su id. */
export function logoDelLibro(wb: ExcelJS.Workbook): number | null {
  if (logosPorLibro.has(wb)) return logosPorLibro.get(wb)!;
  let id: number | null = null;
  try {
    const ruta = path.join(process.cwd(), "public", "documentos", "logo-sirius.png");
    if (fs.existsSync(ruta)) {
      id = wb.addImage({ base64: fs.readFileSync(ruta).toString("base64"), extension: "png" });
    }
  } catch {
    id = null;
  }
  logosPorLibro.set(wb, id);
  return id;
}

// ── Membrete ─────────────────────────────────────────────

/** Columnas (1-based, inclusivas) que ocupa cada zona del membrete. */
export interface ZonasMembrete {
  logo: [number, number];
  titulo: [number, number];
  datos: [number, number];
}

const FILAS_MEMBRETE = 3;
const ALTO_FILA_MEMBRETE = 18; // pt

/**
 * Dibuja el membrete a partir de `fila` (por defecto la 1) y devuelve la
 * primera fila libre debajo, dejando una fila de aire.
 */
export function aplicarMembrete(
  wb: ExcelJS.Workbook,
  ws: ExcelJS.Worksheet,
  formato: FormatoControlado,
  zonas: ZonasMembrete,
  opts: { fila?: number; titulo?: string } = {}
): number {
  const f0 = opts.fila ?? 1;
  const fFin = f0 + FILAS_MEMBRETE - 1;
  const [l0, l1] = zonas.logo;
  const [t0, t1] = zonas.titulo;
  const [d0, d1] = zonas.datos;

  for (let f = f0; f <= fFin; f++) ws.getRow(f).height = ALTO_FILA_MEMBRETE;

  // Logo: zona combinada, imagen anclada a la izquierda y centrada en alto.
  ws.mergeCells(f0, l0, fFin, l1);
  const idLogo = logoDelLibro(wb);
  const altoZonaPx = (FILAS_MEMBRETE * ALTO_FILA_MEMBRETE * 4) / 3;
  const logoW = 96;
  const logoH = Math.round(logoW / 2.44);
  if (idLogo !== null) {
    ws.addImage(idLogo, {
      tl: {
        nativeCol: l0 - 1,
        nativeColOff: 4 * EMU_POR_PX,
        nativeRow: f0 - 1,
        nativeRowOff: Math.round(((altoZonaPx - logoH) / 2) * EMU_POR_PX),
      } as unknown as ExcelJS.Anchor,
      ext: { width: logoW, height: logoH },
      editAs: "oneCell",
    });
  } else {
    const c = ws.getCell(f0, l0);
    c.value = "sirius";
    c.font = { name: FUENTE, size: 16, bold: true, color: { argb: ARGB.AZUL_SIRIUS } };
    c.alignment = { vertical: "middle", horizontal: "left" };
  }

  // Título: tipo documental · proceso + nombre del formato.
  ws.mergeCells(f0, t0, fFin, t1);
  const cTitulo = ws.getCell(f0, t0);
  cTitulo.value = {
    richText: [
      {
        text: `${lineaTipoProceso(formato)}\n`,
        font: { name: FUENTE, size: 8, bold: true, color: { argb: ARGB.AZUL_SIRIUS } },
      },
      {
        text: opts.titulo ?? formato.titulo,
        font: { name: FUENTE, size: 12, bold: true, color: { argb: ARGB.NEGRO } },
      },
    ],
  };
  // La fuente de la celda también va en Arial: sin ella Excel la reporta como
  // Calibri aunque cada tramo del texto enriquecido ya tenga la suya.
  cTitulo.font = { name: FUENTE, size: 12, bold: true, color: { argb: ARGB.NEGRO } };
  cTitulo.alignment = { vertical: "middle", horizontal: "left", wrapText: true, indent: 1 };

  // Datos: CÓDIGO / VERSIÓN / FECHA, una fila cada uno.
  const datos: [string, string, boolean][] = [
    ["CÓDIGO", formato.codigo, true],
    ["VERSIÓN", formato.version, false],
    ["FECHA", formato.fecha ?? SIN_DATO, false],
  ];
  datos.forEach(([etiqueta, valor, negrita], i) => {
    const f = f0 + i;
    const fuenteEtiqueta = { name: FUENTE, size: 8, color: { argb: ARGB.GRIS_AUXILIAR } };
    const fuenteValor = { name: FUENTE, size: 9.5, bold: negrita, color: { argb: ARGB.NEGRO } };
    if (d1 > d0) {
      // Etiqueta en la primera columna y valor en el resto: queda tabulado.
      const cE = ws.getCell(f, d0);
      cE.value = etiqueta;
      cE.font = fuenteEtiqueta;
      cE.alignment = { vertical: "middle", horizontal: "left" };
      if (d1 > d0 + 1) ws.mergeCells(f, d0 + 1, f, d1);
      const cV = ws.getCell(f, d0 + 1);
      cV.value = valor;
      cV.font = fuenteValor;
      cV.alignment = { vertical: "middle", horizontal: "left" };
    } else {
      const c = ws.getCell(f, d0);
      c.value = {
        richText: [
          { text: `${etiqueta}  `, font: fuenteEtiqueta },
          { text: valor, font: fuenteValor },
        ],
      };
      c.font = fuenteValor;
      c.alignment = { vertical: "middle", horizontal: "left" };
    }
  });

  // Divisorias: vertical antes del título e inferior a todo lo ancho.
  const primera = Math.min(l0, t0, d0);
  const ultima = Math.max(l1, t1, d1);
  for (let col = primera; col <= ultima; col++) {
    const c = ws.getCell(fFin, col);
    c.border = { ...c.border, bottom: { style: "thin", color: { argb: ARGB.GRIS_CLARO } } };
  }
  for (let f = f0; f <= fFin; f++) {
    const c = ws.getCell(f, t0);
    c.border = { ...c.border, left: { style: "thin", color: { argb: ARGB.GRIS_CLARO } } };
  }
  // Las celdas que solo llevan borde (zona del logo, combinadas) quedarían en
  // Calibri, la fuente por defecto de Excel.
  for (let f = f0; f <= fFin; f++) {
    for (let col = primera; col <= ultima; col++) {
      const c = ws.getCell(f, col);
      if (c.font?.name !== FUENTE) c.font = { ...c.font, name: FUENTE };
    }
  }

  ws.getRow(fFin + 1).height = 8;
  return fFin + 2;
}

/** Filas que ocupa el membrete (para `printTitlesRow`, p. ej. `"1:3"`). */
export function filasMembrete(fila = 1): string {
  return `${fila}:${fila + FILAS_MEMBRETE - 1}`;
}

// ── Página e impresión ───────────────────────────────────

/**
 * Pie de impresión de la plantilla V02: numeración a la izquierda en Consolas
 * y la leyenda de documento controlado a la derecha en gris auxiliar.
 */
export const PIE_IMPRESION =
  `&L&"Consolas,Regular"&10&P&K9AA8B8 / &N` +
  `&R&"Arial,Regular"&7&K5B6B7F${LEYENDA_DOCUMENTO_CONTROLADO}`;

/**
 * Papel, orientación, márgenes, pie de impresión y, si se indica, las filas
 * que se repiten arriba de cada hoja (membrete + encabezado de la tabla).
 */
export function configurarHoja(
  ws: ExcelJS.Worksheet,
  opts: {
    orientacion: "portrait" | "landscape";
    papel?: "letter" | "a4";
    /** `"1:5"`: filas que se repiten en cada hoja impresa. */
    filasRepetir?: string;
    /** Ajusta todas las columnas a una hoja de ancho (por defecto sí). */
    ajustarAlAncho?: boolean;
  }
): void {
  const ajustar = opts.ajustarAlAncho ?? true;
  ws.pageSetup = {
    ...ws.pageSetup,
    // 9 = A4, 1 = carta (códigos de Office; el enum de ExcelJS no los exporta).
    paperSize: (opts.papel === "a4" ? 9 : 1) as ExcelJS.PageSetup["paperSize"],
    orientation: opts.orientacion,
    fitToPage: ajustar,
    fitToWidth: ajustar ? 1 : undefined,
    fitToHeight: ajustar ? 0 : undefined,
    horizontalCentered: true,
    margins: { left: 0.5, right: 0.5, top: 0.5, bottom: 0.6, header: 0.25, footer: 0.3 },
    ...(opts.filasRepetir ? { printTitlesRow: opts.filasRepetir } : {}),
  };
  ws.headerFooter = { ...ws.headerFooter, oddFooter: PIE_IMPRESION, evenFooter: PIE_IMPRESION };
  ws.views = [{ ...(ws.views?.[0] ?? {}), showGridLines: false } as ExcelJS.WorksheetView];
}

// ── Celdas ───────────────────────────────────────────────

/** Encabezado de tabla: Arial negrita blanco sobre Azul Sirius, bordes #DCE3EB. */
export function estiloEncabezado(cell: ExcelJS.Cell, opts: { tamano?: number } = {}): void {
  cell.font = { name: FUENTE, size: opts.tamano ?? 10, bold: true, color: { argb: ARGB.BLANCO } };
  cell.fill = relleno(ARGB.AZUL_SIRIUS);
  cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
  cell.border = BORDE;
}

/**
 * Celda de datos: Arial Navy, fondo blanco o #F0F4F9 en filas alternas,
 * bordes #DCE3EB. `indiceFila` empieza en 0 con la primera fila de datos
 * (que va con fondo, como en la plantilla).
 */
export function estiloCelda(
  cell: ExcelJS.Cell,
  indiceFila: number,
  opts: { negrita?: boolean; horizontal?: "left" | "center" | "right"; tamano?: number } = {}
): void {
  cell.font = { name: FUENTE, size: opts.tamano ?? 10, bold: opts.negrita, color: { argb: ARGB.NAVY } };
  cell.fill = relleno(indiceFila % 2 === 0 ? ARGB.AZUL_FILA_PAR : ARGB.BLANCO);
  cell.alignment = { vertical: "middle", horizontal: opts.horizontal ?? "left", wrapText: true };
  cell.border = BORDE;
}

/** Etiqueta de un bloque etiqueta/valor (fecha, responsable…). */
export function estiloEtiqueta(cell: ExcelJS.Cell, opts: { tamano?: number } = {}): void {
  cell.font = { name: FUENTE, size: opts.tamano ?? 10, bold: true, color: { argb: ARGB.NAVY } };
  cell.fill = relleno(ARGB.AZUL_FILA_PAR);
  cell.alignment = { vertical: "middle", horizontal: "left", wrapText: true };
  cell.border = BORDE;
}

/** Valor de un bloque etiqueta/valor, sobre blanco. */
export function estiloValor(cell: ExcelJS.Cell, opts: { tamano?: number; horizontal?: "left" | "center" } = {}): void {
  cell.font = { name: FUENTE, size: opts.tamano ?? 10, color: { argb: ARGB.NAVY } };
  cell.fill = relleno(ARGB.BLANCO);
  cell.alignment = { vertical: "middle", horizontal: opts.horizontal ?? "left", wrapText: true };
  cell.border = BORDE;
}

/** Aplica `estiloEncabezado` a un rango de una fila. */
export function filaEncabezado(
  ws: ExcelJS.Worksheet,
  fila: number,
  desde: number,
  hasta: number,
  opts: { alto?: number; tamano?: number } = {}
): void {
  for (let c = desde; c <= hasta; c++) estiloEncabezado(ws.getCell(fila, c), opts);
  if (opts.alto) ws.getRow(fila).height = opts.alto;
}

/**
 * Franja combinada de encabezado de un bloque (sección, equipo, categoría):
 * blanco en negrita sobre Azul Sirius.
 */
export function bandaEncabezado(
  ws: ExcelJS.Worksheet,
  fila: number,
  desde: number,
  hasta: number,
  texto: string,
  opts: { alto?: number; horizontal?: "left" | "center" } = {}
): void {
  if (hasta > desde) ws.mergeCells(fila, desde, fila, hasta);
  const c = ws.getCell(fila, desde);
  c.value = texto;
  for (let col = desde; col <= hasta; col++) estiloEncabezado(ws.getCell(fila, col));
  c.alignment = { vertical: "middle", horizontal: opts.horizontal ?? "center", wrapText: true };
  ws.getRow(fila).height = opts.alto ?? 20;
}

/**
 * Título de sección (§7.2): Arial negrita negro, sin color institucional,
 * subrayado por una línea #DCE3EB.
 */
export function tituloSeccion(
  ws: ExcelJS.Worksheet,
  fila: number,
  desde: number,
  hasta: number,
  texto: string
): void {
  if (hasta > desde) ws.mergeCells(fila, desde, fila, hasta);
  const c = ws.getCell(fila, desde);
  c.value = texto;
  c.font = { name: FUENTE, size: 11, bold: true, color: { argb: ARGB.NEGRO } };
  c.alignment = { vertical: "bottom", horizontal: "left" };
  for (let col = desde; col <= hasta; col++) {
    const cc = ws.getCell(fila, col);
    cc.border = { bottom: LINEA_GRIS };
  }
  ws.getRow(fila).height = 22;
}

/** Valor para una celda: «—» cuando no aplica (PRC-SST-001 §7.5). */
export function valorCelda(valor: string | number | null | undefined): string | number {
  if (typeof valor === "number") return valor;
  if (valor === null || valor === undefined || String(valor).trim() === "") return SIN_DATO;
  return valor;
}
