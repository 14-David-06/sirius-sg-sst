// ══════════════════════════════════════════════════════════
// Membrete, pie y tablas institucionales para PDF (jsPDF)
//
// Traslada a jsPDF la plantilla SIRIUS_SG_3F_Plantilla_V02.docx que exige el
// PRC-SST-001 v02:
//
//   ┌──────────┬─────────────────────────────┬──────────────────────┐
//   │  logo    │ Formato · SG-SST            │ CÓDIGO   FT-SST-021  │
//   │          │ Registro de Asistencia      │ VERSIÓN  01          │
//   │          │                             │ FECHA    02/10/2023  │
//   │          │                             │ PÁGINA   01 de 03    │
//   └──────────┴─────────────────────────────┴──────────────────────┘
//    ...contenido...
//   01 / 03   ─────── Documento controlado. Toda copia impresa se considera no controlada.
//
// Uso:
//   const doc = new jsPDF({ unit: "mm", format: "letter", compress: true });
//   let y = Y_CONTENIDO;
//   autoTable(doc, { ...opcionesTabla(doc), startY: y, head, body });
//   ...
//   aplicarMembreteYPie(doc, FORMATOS.ASISTENCIA);   // al final, una sola vez
//
// El membrete se dibuja al final porque lleva «PÁGINA 01 de NN» y el total
// solo se conoce cuando el documento está completo. El contenido de cada
// página debe empezar en `Y_CONTENIDO` y no pasar de `limiteInferior(doc)`.
//
// Arial → Helvetica (métricamente equivalente) y Consolas → Courier: son las
// fuentes estándar de PDF y no hay que incrustar archivos de fuente.
// ══════════════════════════════════════════════════════════
import type { jsPDF } from "jspdf";
import autoTable, { type CellInput, type Styles, type UserOptions } from "jspdf-autotable";
import fs from "fs";
import path from "path";
import {
  LEYENDA_DOCUMENTO_CONTROLADO,
  RGB,
  SIN_DATO_PDF,
  dosDigitos,
  type RGB as ColorRGB,
} from "./estandar";
import { lineaTipoProceso, type FormatoControlado } from "./listadoMaestro";

// ── Geometría (mm), medida sobre la plantilla V02 ────────

/** Margen lateral por defecto. */
export const MARGEN_X = 15;
/** Borde superior del membrete. */
const MEMBRETE_Y = 10;
/** Del borde superior del membrete a su línea inferior. */
const MEMBRETE_ALTO = 19;
/** Columna del logo (2000 twips en la plantilla). */
const COL_LOGO = 35;
/** Columna CÓDIGO / VERSIÓN / FECHA / PÁGINA (2600 twips). */
const COL_DATOS = 46;
/** Tabulación entre etiqueta y valor en la columna de datos (900 twips). */
const TAB_DATOS = 16;
/** Logo: 19,4 × 7,9 mm en la plantilla (proporción 2,44). */
const LOGO_W = 19.4;
const LOGO_H = 7.95;
/** Línea base del pie, medida desde el borde inferior de la hoja. */
const PIE_DESDE_ABAJO = 10;
/** Ancho de la columna de numeración del pie (1080 twips). */
const PIE_COL_NUMERO = 19;

/** Primera Y disponible para el contenido en cualquier página. */
export const Y_CONTENIDO = MEMBRETE_Y + MEMBRETE_ALTO + 6;

/** Última Y que puede ocupar el contenido sin tocar el pie. */
export function limiteInferior(doc: jsPDF): number {
  return doc.internal.pageSize.getHeight() - PIE_DESDE_ABAJO - 8;
}

/** Ancho útil entre márgenes. */
export function anchoContenido(doc: jsPDF, margenX = MARGEN_X): number {
  return doc.internal.pageSize.getWidth() - 2 * margenX;
}

// ── Logo ─────────────────────────────────────────────────

let logoEnCache: string | null | undefined;

/**
 * Logo oficial tomado de la plantilla V02 (`public/documentos/logo-sirius.png`),
 * como data URL. `null` si no está: el membrete pone el nombre en texto.
 */
export function cargarLogoDocumento(): string | null {
  if (logoEnCache !== undefined) return logoEnCache;
  try {
    const ruta = path.join(process.cwd(), "public", "documentos", "logo-sirius.png");
    logoEnCache = fs.existsSync(ruta)
      ? `data:image/png;base64,${fs.readFileSync(ruta).toString("base64")}`
      : null;
  } catch {
    logoEnCache = null;
  }
  return logoEnCache;
}

// ── Texto seguro ─────────────────────────────────────────

const TRANSLITERACIONES: [RegExp, string][] = [
  [/[–—−]/g, "-"], // – — −
  [/[‘’‚]/g, "'"],
  [/[“”„]/g, '"'],
  [/…/g, "..."],
  [/[•●]/g, "·"], // • ● → punto medio, que sí está en WinAnsi
];

/**
 * Deja el texto en el juego de caracteres que dibujan las fuentes estándar de
 * jsPDF (WinAnsi). Un solo carácter fuera de ese juego hace que jsPDF codifique
 * la línea entera en UTF-16 y salga ilegible.
 */
export function textoPdf(valor: unknown): string {
  if (valor === null || valor === undefined) return "";
  const transcrito = TRANSLITERACIONES.reduce(
    (t, [patron, reemplazo]) => t.replace(patron, reemplazo),
    String(valor)
  );
  return transcrito.replace(/[^\n -ÿ]/g, " ").replace(/[ \t]+/g, " ").trim();
}

/** `textoPdf` + «-» cuando el valor está vacío (PRC-SST-001 §7.5). */
export function celdaPdf(valor: unknown): string {
  const t = textoPdf(valor);
  return t === "" ? SIN_DATO_PDF : t;
}

// ── Membrete y pie ───────────────────────────────────────

export interface OpcionesMembrete {
  margenX?: number;
  /** Data URL del logo. Por defecto, `cargarLogoDocumento()`. */
  logo?: string | null;
  /** Reemplaza el título del formato (p. ej. un documento con varias partes). */
  titulo?: string | ((pagina: number) => string);
}

function setFill(doc: jsPDF, c: ColorRGB) {
  doc.setFillColor(c[0], c[1], c[2]);
}
function setDraw(doc: jsPDF, c: ColorRGB) {
  doc.setDrawColor(c[0], c[1], c[2]);
}
function setText(doc: jsPDF, c: ColorRGB) {
  doc.setTextColor(c[0], c[1], c[2]);
}

/** pt → mm de alto de línea con interlineado sencillo de Arial (~1,15). */
function altoLinea(pt: number, factor = 1.15): number {
  return (pt * factor * 25.4) / 72;
}

/** Dibuja el membrete de una página. Normalmente se usa `aplicarMembreteYPie`. */
export function dibujarMembrete(
  doc: jsPDF,
  formato: FormatoControlado,
  pagina: number,
  total: number,
  opts: OpcionesMembrete = {}
): void {
  const M = opts.margenX ?? MARGEN_X;
  const CW = anchoContenido(doc, M);
  const y0 = MEMBRETE_Y;
  const yLinea = y0 + MEMBRETE_ALTO;
  const altoUtil = MEMBRETE_ALTO - 3.9; // la plantilla deja 220 twips abajo
  const logo = opts.logo === undefined ? cargarLogoDocumento() : opts.logo;

  // Líneas divisorias: inferior a todo lo ancho y vertical antes del título.
  setDraw(doc, RGB.GRIS_CLARO);
  doc.setLineWidth(0.26);
  doc.line(M, yLinea, M + CW, yLinea);
  doc.line(M + COL_LOGO, y0, M + COL_LOGO, yLinea);

  // Columna izquierda: logo.
  const yLogo = y0 + (altoUtil - LOGO_H) / 2;
  let logoDibujado = false;
  if (logo) {
    try {
      doc.addImage(logo, "PNG", M, yLogo, LOGO_W, LOGO_H, "logo-sirius", "FAST");
      logoDibujado = true;
    } catch {
      /* cae al nombre en texto */
    }
  }
  if (!logoDibujado) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(16);
    setText(doc, RGB.AZUL_SIRIUS);
    doc.text("sirius", M, yLogo + LOGO_H - 1.5);
  }

  // Columna central: tipo documental · proceso, y el título en negrita.
  const xC = M + COL_LOGO + 6;
  const anchoC = CW - COL_LOGO - COL_DATOS - 6 - 4;
  const titulo = textoPdf(
    typeof opts.titulo === "function"
      ? opts.titulo(pagina)
      : opts.titulo ?? formato.titulo
  );

  doc.setFont("helvetica", "bold");
  let ptTitulo = 12;
  doc.setFontSize(ptTitulo);
  let lineasTitulo = doc.splitTextToSize(titulo, anchoC) as string[];
  // Un título que no cabe en dos líneas baja de cuerpo en vez de desbordar.
  while (lineasTitulo.length > 2 && ptTitulo > 9) {
    ptTitulo -= 0.5;
    doc.setFontSize(ptTitulo);
    lineasTitulo = doc.splitTextToSize(titulo, anchoC) as string[];
  }
  const altoTipo = altoLinea(7.5) + 0.9;
  const lhTitulo = altoLinea(ptTitulo, 1.2);
  const bloque = altoTipo + lineasTitulo.length * lhTitulo;
  let yC = y0 + (altoUtil - bloque) / 2;

  doc.setFontSize(7.5);
  setText(doc, RGB.AZUL_SIRIUS);
  doc.text(textoPdf(lineaTipoProceso(formato)), xC, yC + altoLinea(7.5) * 0.8, {
    charSpace: 0.35,
  });
  yC += altoTipo;

  doc.setFontSize(ptTitulo);
  setText(doc, RGB.NEGRO);
  lineasTitulo.forEach((linea, i) => {
    doc.text(linea, xC, yC + lhTitulo * 0.8 + i * lhTitulo);
  });

  // Columna derecha: CÓDIGO, VERSIÓN, FECHA, PÁGINA.
  const xD = M + CW - COL_DATOS;
  const filas: [string, string, boolean][] = [
    ["CÓDIGO", formato.codigo, true],
    ["VERSIÓN", formato.version, false],
    ["FECHA", formato.fecha ?? SIN_DATO_PDF, false],
    ["PÁGINA", `${dosDigitos(pagina)} de ${dosDigitos(total)}`, false],
  ];
  const lhDatos = altoLinea(9, 1.2);
  const yD = y0 + (altoUtil - filas.length * lhDatos) / 2;
  filas.forEach(([etiqueta, valor, negrita], i) => {
    const yy = yD + lhDatos * 0.8 + i * lhDatos;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    setText(doc, RGB.GRIS_AUXILIAR);
    doc.text(etiqueta, xD, yy);
    doc.setFont("helvetica", negrita ? "bold" : "normal");
    doc.setFontSize(9);
    setText(doc, RGB.NEGRO);
    doc.text(valor, xD + TAB_DATOS, yy);
  });
}

/** Dibuja el pie de una página: «01 / 06» y la leyenda de documento controlado. */
export function dibujarPie(
  doc: jsPDF,
  pagina: number,
  total: number,
  opts: { margenX?: number } = {}
): void {
  const M = opts.margenX ?? MARGEN_X;
  const CW = anchoContenido(doc, M);
  const yBase = doc.internal.pageSize.getHeight() - PIE_DESDE_ABAJO;

  setDraw(doc, RGB.GRIS_CLARO);
  doc.setLineWidth(0.26);
  doc.line(M + PIE_COL_NUMERO, yBase - 4.4, M + CW, yBase - 4.4);

  doc.setFont("courier", "normal");
  doc.setFontSize(10);
  setText(doc, RGB.NEGRO);
  const actual = dosDigitos(pagina);
  doc.text(actual, M, yBase);
  setText(doc, RGB.GRIS_NUMERACION);
  doc.text(` / ${dosDigitos(total)}`, M + doc.getTextWidth(actual), yBase);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7);
  setText(doc, RGB.GRIS_AUXILIAR);
  doc.text(LEYENDA_DOCUMENTO_CONTROLADO, M + CW, yBase, { align: "right" });
}

/**
 * Membrete y pie en todas las páginas. Se llama una vez, cuando el documento
 * ya está completo, justo antes de `doc.output(...)`.
 */
export function aplicarMembreteYPie(
  doc: jsPDF,
  formato: FormatoControlado,
  opts: OpcionesMembrete = {}
): void {
  const total = doc.getNumberOfPages();
  const logo = opts.logo === undefined ? cargarLogoDocumento() : opts.logo;
  for (let p = 1; p <= total; p++) {
    doc.setPage(p);
    dibujarMembrete(doc, formato, p, total, { ...opts, logo });
    dibujarPie(doc, p, total, opts);
  }
}

// ── Flujo de página ──────────────────────────────────────

/** Agrega una página (mismo tamaño y orientación) y devuelve dónde empezar. */
export function nuevaPagina(doc: jsPDF): number {
  doc.addPage();
  return Y_CONTENIDO;
}

/** Si el bloque no cabe en lo que queda de la página, salta a una nueva. */
export function asegurarEspacio(doc: jsPDF, y: number, alto: number): number {
  return y + alto > limiteInferior(doc) ? nuevaPagina(doc) : y;
}

/** Y donde terminó la última tabla de jsPDF-AutoTable. */
export function finTabla(doc: jsPDF): number {
  return (doc as jsPDF & { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
}

// ── Tablas ───────────────────────────────────────────────

/**
 * Estilo institucional para jsPDF-AutoTable (PRC-SST-001 §7.2 y §7.5):
 * encabezado blanco en negrita sobre Azul Sirius que se repite en cada página,
 * contenido Navy, filas alternas #F0F4F9 y bordes #DCE3EB.
 *
 * Se esparce y luego se sobrescribe lo propio de cada tabla:
 *   autoTable(doc, { ...opcionesTabla(doc), startY: y, head, body, columnStyles });
 */
export function opcionesTabla(
  doc: jsPDF,
  opts: { margenX?: number; tamano?: number } = {}
): UserOptions {
  const M = opts.margenX ?? MARGEN_X;
  const tamano = opts.tamano ?? 8;
  return {
    theme: "grid",
    showHead: "everyPage",
    rowPageBreak: "avoid",
    margin: {
      top: Y_CONTENIDO,
      bottom: doc.internal.pageSize.getHeight() - limiteInferior(doc),
      left: M,
      right: M,
    },
    styles: {
      font: "helvetica",
      fontSize: tamano,
      textColor: RGB.NAVY,
      fillColor: RGB.BLANCO,
      lineColor: RGB.GRIS_CLARO,
      lineWidth: 0.2,
      cellPadding: 1.6,
      valign: "middle",
      overflow: "linebreak",
    },
    headStyles: {
      fillColor: RGB.AZUL_SIRIUS,
      textColor: RGB.BLANCO,
      fontStyle: "bold",
      halign: "center",
    },
    alternateRowStyles: { fillColor: RGB.AZUL_FILA_PAR },
  };
}

/** Estilo de una celda de encabezado suelta (p. ej. dentro de `body`). */
export const ESTILO_CELDA_ENCABEZADO: Partial<Styles> = {
  fillColor: RGB.AZUL_SIRIUS,
  textColor: RGB.BLANCO,
  fontStyle: "bold",
  halign: "center",
};

/** Estilo de la etiqueta en una tabla etiqueta/valor. */
export const ESTILO_ETIQUETA: Partial<Styles> = {
  fillColor: RGB.AZUL_FILA_PAR,
  textColor: RGB.NAVY,
  fontStyle: "bold",
};

/**
 * Resalta un resultado desfavorable sin salirse de la paleta (§7.1 no admite
 * rojos ni amarillos): negrita en Navy. Los favorables quedan en texto normal.
 */
export function estiloResultado(desfavorable: boolean): Partial<Styles> {
  return desfavorable ? { fontStyle: "bold", textColor: RGB.NAVY } : {};
}

/**
 * Bloque de datos generales (fecha, responsable, área…) como tabla de
 * etiqueta/valor. Con `columnas: 4` van dos pares por fila.
 * Devuelve la Y siguiente.
 */
export function tablaDatos(
  doc: jsPDF,
  pares: [string, unknown][],
  y: number,
  opts: { columnas?: 2 | 4; margenX?: number; anchoEtiqueta?: number; tamano?: number } = {}
): number {
  const M = opts.margenX ?? MARGEN_X;
  const CW = anchoContenido(doc, M);
  const columnas = opts.columnas ?? 4;
  const porFila = columnas / 2;
  const anchoEtiqueta = opts.anchoEtiqueta ?? (columnas === 4 ? CW * 0.17 : CW * 0.3);
  const anchoValor = CW / porFila - anchoEtiqueta;

  const body: CellInput[][] = [];
  for (let i = 0; i < pares.length; i += porFila) {
    const fila: CellInput[] = [];
    for (let j = 0; j < porFila; j++) {
      const par = pares[i + j];
      if (par) {
        fila.push({ content: textoPdf(par[0]).toUpperCase(), styles: ESTILO_ETIQUETA });
        fila.push(celdaPdf(par[1]));
      } else {
        fila.push({ content: "", colSpan: 2 });
      }
    }
    body.push(fila);
  }

  const columnStyles: UserOptions["columnStyles"] = {};
  for (let j = 0; j < porFila; j++) {
    columnStyles[j * 2] = { cellWidth: anchoEtiqueta };
    columnStyles[j * 2 + 1] = { cellWidth: anchoValor };
  }

  const base = opcionesTabla(doc, { margenX: M, tamano: opts.tamano });
  autoTable(doc, {
    ...base,
    startY: y,
    body,
    columnStyles,
    // Sin franjas: aquí el fondo lo marca la etiqueta, no la fila.
    alternateRowStyles: {},
  });
  return finTabla(doc);
}

// ── Títulos ──────────────────────────────────────────────

/**
 * Título de sección (PRC-SST-001 §7.2): negrita, negro, sin color
 * institucional en el texto. Lo subraya una línea gris claro.
 * Devuelve la Y siguiente.
 */
export function tituloSeccion(
  doc: jsPDF,
  texto: string,
  y: number,
  opts: { margenX?: number; tamano?: number } = {}
): number {
  const M = opts.margenX ?? MARGEN_X;
  const tamano = opts.tamano ?? 10;
  y = asegurarEspacio(doc, y, 14);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(tamano);
  setText(doc, RGB.NEGRO);
  const yTexto = y + altoLinea(tamano) * 0.8 + 2;
  doc.text(textoPdf(texto), M, yTexto);
  setDraw(doc, RGB.GRIS_CLARO);
  doc.setLineWidth(0.26);
  doc.line(M, yTexto + 1.6, M + anchoContenido(doc, M), yTexto + 1.6);
  return yTexto + 4;
}

/**
 * Franja de encabezado de un bloque tabular (equipo, categoría, sección de un
 * formato): blanco en negrita sobre Azul Sirius, igual que el encabezado de
 * tabla. Devuelve la Y siguiente.
 */
export function bandaEncabezado(
  doc: jsPDF,
  texto: string,
  y: number,
  opts: { margenX?: number; x?: number; ancho?: number; alto?: number; tamano?: number; alinear?: "left" | "center" } = {}
): number {
  const M = opts.margenX ?? MARGEN_X;
  const x = opts.x ?? M;
  const ancho = opts.ancho ?? anchoContenido(doc, M);
  const alto = opts.alto ?? 7;
  const tamano = opts.tamano ?? 8.5;
  setFill(doc, RGB.AZUL_SIRIUS);
  doc.rect(x, y, ancho, alto, "F");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(tamano);
  setText(doc, RGB.BLANCO);
  const yTexto = y + alto / 2 + (tamano * 25.4) / 72 / 2.8;
  if (opts.alinear === "left") {
    doc.text(textoPdf(texto), x + 2.5, yTexto);
  } else {
    doc.text(textoPdf(texto), x + ancho / 2, yTexto, { align: "center" });
  }
  return y + alto;
}

/** Párrafo con ajuste de ancho, en Navy. Devuelve la Y siguiente. */
export function parrafo(
  doc: jsPDF,
  texto: string,
  y: number,
  opts: { margenX?: number; x?: number; ancho?: number; tamano?: number; estilo?: "normal" | "bold" | "italic"; color?: ColorRGB } = {}
): number {
  const M = opts.margenX ?? MARGEN_X;
  const x = opts.x ?? M;
  const ancho = opts.ancho ?? anchoContenido(doc, M);
  const tamano = opts.tamano ?? 9;
  doc.setFont("helvetica", opts.estilo ?? "normal");
  doc.setFontSize(tamano);
  setText(doc, opts.color ?? RGB.NAVY);
  const lineas = doc.splitTextToSize(textoPdf(texto), ancho) as string[];
  const lh = altoLinea(tamano, 1.3);
  let yy = y;
  for (const linea of lineas) {
    yy = asegurarEspacio(doc, yy, lh);
    doc.text(linea, x, yy + lh * 0.8);
    yy += lh;
  }
  return yy + 1.5;
}

// ── Firmas de un registro ────────────────────────────────

export interface FirmaRegistro {
  /** «Inspector», «Trabajador», «Responsable del área»… */
  rol: string;
  nombre?: string | null;
  cargo?: string | null;
  /** DD/MM/AAAA. */
  fecha?: string | null;
  /** Imagen de la firma (data URL PNG/JPEG). */
  imagen?: string | null;
}

/**
 * Firmas de quienes diligencian el registro (no es la tabla
 * Elaboró · Revisó · Aprobó, que va en los documentos, no en los formatos).
 *
 * Recuadro con la firma, línea, rol en Azul Sirius y nombre/cargo/fecha en gris
 * auxiliar. Reparte el ancho entre las firmas y salta de página si no caben.
 * Devuelve la Y siguiente.
 */
export function bloqueFirmas(
  doc: jsPDF,
  firmas: FirmaRegistro[],
  y: number,
  opts: { margenX?: number; porFila?: number; altoFirma?: number } = {}
): number {
  if (firmas.length === 0) return y;
  const M = opts.margenX ?? MARGEN_X;
  const CW = anchoContenido(doc, M);
  const porFila = Math.min(opts.porFila ?? 3, firmas.length);
  const separacion = 6;
  const ancho = (CW - separacion * (porFila - 1)) / porFila;
  const altoFirma = opts.altoFirma ?? 18;
  const altoBloque = altoFirma + 17;

  for (let i = 0; i < firmas.length; i += porFila) {
    y = asegurarEspacio(doc, y, altoBloque);
    firmas.slice(i, i + porFila).forEach((f, j) => {
      const x = M + j * (ancho + separacion);
      if (f.imagen) {
        try {
          const formato = f.imagen.startsWith("data:image/jpeg") ? "JPEG" : "PNG";
          const w = Math.min(ancho - 4, altoFirma * 2.6);
          doc.addImage(f.imagen, formato, x + (ancho - w) / 2, y + 1, w, altoFirma - 2);
        } catch {
          /* firma ilegible: queda el espacio en blanco */
        }
      }
      const yLinea = y + altoFirma;
      setDraw(doc, RGB.GRIS_AUXILIAR);
      doc.setLineWidth(0.2);
      doc.line(x, yLinea, x + ancho, yLinea);

      // Punto de acento, como en la tabla de firmas de la plantilla.
      setFill(doc, RGB.AZUL_SIRIUS);
      doc.circle(x + 1.2, yLinea + 3.6, 0.9, "F");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(8);
      setText(doc, RGB.NEGRO);
      doc.text(textoPdf(f.rol), x + 3.2, yLinea + 4.4, { maxWidth: ancho - 3.2 });

      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.5);
      setText(doc, RGB.GRIS_AUXILIAR);
      const lineas = [
        f.nombre ? textoPdf(f.nombre) : "Sin firmar",
        f.cargo ? textoPdf(f.cargo) : "",
        f.fecha ? `Fecha: ${textoPdf(f.fecha)}` : "",
      ].filter(Boolean);
      lineas.forEach((l, k) => {
        doc.text(l, x, yLinea + 8.4 + k * 3.4, { maxWidth: ancho });
      });
    });
    y += altoBloque;
  }
  return y;
}
