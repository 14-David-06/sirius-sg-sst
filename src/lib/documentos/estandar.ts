// ══════════════════════════════════════════════════════════
// Estándar documental del SG-SST — PRC-SST-001 v02 (19/10/2026)
//
// Procedimiento de Control de Documentos y Registros, sección 7:
// colores institucionales, tipografía, membrete, pie de página y
// pautas de presentación (fechas, cifras, celdas vacías, nombre del archivo).
//
// Este módulo no depende de Node ni de jsPDF/ExcelJS: lo pueden importar
// tanto los generadores del servidor como las pantallas del cliente.
// ══════════════════════════════════════════════════════════

/** PRC-SST-001 §7.1 — Colores institucionales. No se admiten otros sin
 *  autorización del custodio (Responsable del SG-SST). */
export const COLOR = {
  /** Encabezado de tablas, membrete, numeración de ítems, viñetas de acento. */
  AZUL_SIRIUS: "#014FA1",
  /** Acento del membrete; indicador «Revisó» en la tabla de firmas. */
  CYAN_SIRIUS: "#00CCFF",
  /** Indicador «Vigente» y de aprobación. */
  VERDE_SIRIUS: "#33CC33",
  /** Títulos de sección, cuerpo del documento, términos en definiciones. */
  NEGRO: "#000000",
  /** Nombre del documento en el membrete y contenido de las tablas. */
  NAVY: "#14233A",
  /** Etiquetas CÓDIGO/VERSIÓN/FECHA, nombres y cargos en firmas. */
  GRIS_AUXILIAR: "#5B6B7F",
  /** Bordes de tablas y líneas divisorias del membrete. */
  GRIS_CLARO: "#DCE3EB",
  /** Fondo de las filas pares de las tablas de datos. */
  AZUL_FILA_PAR: "#F0F4F9",
  BLANCO: "#FFFFFF",
  /** Total de páginas en el pie («01 / 06»), tal como lo trae la plantilla V02. */
  GRIS_NUMERACION: "#9AA8B8",
} as const;

export type ColorInstitucional = keyof typeof COLOR;
export type RGB = [number, number, number];

function hexARgb(hex: string): RGB {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Los mismos colores en RGB, para jsPDF (`doc.setFillColor(...RGB.AZUL_SIRIUS)`). */
export const RGB = Object.fromEntries(
  Object.entries(COLOR).map(([k, v]) => [k, hexARgb(v)])
) as { readonly [K in ColorInstitucional]: RGB };

/** Los mismos colores en ARGB, para ExcelJS (`{ argb: ARGB.AZUL_SIRIUS }`). */
export const ARGB = Object.fromEntries(
  Object.entries(COLOR).map(([k, v]) => [k, "FF" + v.slice(1).toUpperCase()])
) as { readonly [K in ColorInstitucional]: string };

/** PRC-SST-001 §7.4 — leyenda del pie de página. */
export const LEYENDA_DOCUMENTO_CONTROLADO =
  "Documento controlado. Toda copia impresa se considera no controlada.";

/**
 * PRC-SST-001 §7.5 — «No se dejan celdas vacías: se usa «—» cuando no aplica».
 *
 * En Excel va el guion largo. En PDF va `-`: las fuentes estándar de jsPDF no
 * tienen el guion largo y lo borran sin avisar (verificado con jsPDF 4.2).
 */
export const SIN_DATO = "—";
export const SIN_DATO_PDF = "-";

/** Devuelve el valor o el marcador de «no aplica». */
export function oSinDato(
  valor: string | number | null | undefined,
  marcador: string = SIN_DATO
): string {
  if (valor === null || valor === undefined) return marcador;
  const texto = String(valor).trim();
  return texto === "" ? marcador : texto;
}

// ── Fechas, horas y cifras (PRC-SST-001 §7.5) ────────────
// Fechas DD/MM/AAAA, horas de 24 horas, coma como separador decimal.
// Zona horaria del proyecto: America/Bogota.

const ZONA = "America/Bogota";

function aFecha(valor: string | Date): Date | null {
  if (valor instanceof Date) return isNaN(valor.getTime()) ? null : valor;
  const texto = valor.trim();
  if (!texto) return null;
  // Airtable entrega las fechas sin hora como YYYY-MM-DD. JavaScript las toma
  // como medianoche UTC, que en Bogotá es el día anterior: se fija el mediodía.
  const d = /^\d{4}-\d{2}-\d{2}$/.test(texto)
    ? new Date(`${texto}T12:00:00`)
    : new Date(texto);
  return isNaN(d.getTime()) ? null : d;
}

/** `2026-10-19` o un `Date` → `19/10/2026`. Vacío o inválido → `marcador`. */
export function formatearFecha(
  valor: string | Date | null | undefined,
  marcador: string = SIN_DATO
): string {
  if (!valor) return marcador;
  const d = aFecha(valor);
  if (!d) return marcador;
  return d.toLocaleDateString("es-CO", {
    timeZone: ZONA,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

/** Hora de 24 horas: `14:30`. */
export function formatearHora(
  valor: string | Date | null | undefined,
  marcador: string = SIN_DATO
): string {
  if (!valor) return marcador;
  // Una hora suelta («2:30 PM», «14:30») no es una fecha: se normaliza aparte.
  if (typeof valor === "string" && !/\d{4}-\d{2}-\d{2}/.test(valor)) {
    return normalizarHora(valor) ?? marcador;
  }
  const d = aFecha(valor);
  if (!d) return marcador;
  return d.toLocaleTimeString("es-CO", {
    timeZone: ZONA,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
}

/** `19/10/2026 14:30`. */
export function formatearFechaHora(
  valor: string | Date | null | undefined,
  marcador: string = SIN_DATO
): string {
  if (!valor) return marcador;
  const fecha = formatearFecha(valor, "");
  const hora = formatearHora(valor, "");
  if (!fecha) return marcador;
  return hora ? `${fecha} ${hora}` : fecha;
}

/** «2:30 PM», «2:30 p. m.», «14:30:00» → «14:30». `null` si no se reconoce. */
export function normalizarHora(texto: string): string | null {
  const m = texto
    .trim()
    .toLowerCase()
    .match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(a\.?\s*m\.?|p\.?\s*m\.?)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2];
  const sufijo = m[3]?.replace(/[\s.]/g, "");
  if (sufijo === "pm" && h < 12) h += 12;
  if (sufijo === "am" && h === 12) h = 0;
  if (h > 23) return null;
  return `${String(h).padStart(2, "0")}:${min}`;
}

/** Cifra con coma decimal y punto de miles: `1.234,5`. */
export function formatearNumero(
  valor: number | null | undefined,
  decimales = 0,
  marcador: string = SIN_DATO
): string {
  if (valor === null || valor === undefined || !Number.isFinite(valor)) return marcador;
  return valor.toLocaleString("es-CO", {
    minimumFractionDigits: decimales,
    maximumFractionDigits: decimales,
  });
}

/** Porcentaje con coma decimal: `85,5 %`. Recibe el valor ya en escala 0–100. */
export function formatearPorcentaje(
  valor: number | null | undefined,
  decimales = 1,
  marcador: string = SIN_DATO
): string {
  const n = formatearNumero(valor, decimales, "");
  return n ? `${n} %` : marcador;
}

/** Número de página en dos dígitos, como lo pide el pie: `01`, `12`. */
export function dosDigitos(n: number): string {
  return String(n).padStart(2, "0");
}
