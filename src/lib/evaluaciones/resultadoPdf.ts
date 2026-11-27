// ══════════════════════════════════════════════════════════
// Resultado de una evaluación aplicada — sección PDF (PRC-SST-001 v02)
//
// Lo comparten /api/evaluaciones/resultado-pdf (una evaluación) y
// /api/evaluaciones/resultado-pdf-unificado (todas las de un evento, una por
// sección). Solo dibuja el cuerpo: membrete y pie los pone quien arma el
// documento con `aplicarMembreteYPie`.
// ══════════════════════════════════════════════════════════
import type { jsPDF } from "jspdf";
import autoTable, { type CellInput, type RowInput } from "jspdf-autotable";
import { RGB, formatearFecha, formatearNumero, formatearPorcentaje } from "@/lib/documentos/estandar";
import {
  anchoContenido,
  asegurarEspacio,
  bloqueFirmas,
  celdaPdf,
  estiloResultado,
  finTabla,
  opcionesTabla,
  tablaDatos,
  textoPdf,
  tituloSeccion,
} from "@/lib/documentos/pdf";

export interface PreguntaResultado {
  texto: string;
  respuestaDada: string;
  respuestaCorrecta: string;
  esCorrecta: boolean;
  puntaje: number;
  explicacion: string;
}

export interface DatosResultadoEvaluacion {
  nombres: string;
  cedula: string;
  cargo: string;
  /** YYYY-MM-DD */
  fecha: string;
  plantillaNombre: string;
  /** Nombre del evento de capacitación, cuando se conoce. */
  evento?: string;
  intento: number;
  /** Minutos que tomó responder; 0 si no se registró. */
  tiempo: number;
  puntajeObt: number;
  puntajeMax: number;
  porcentaje: number;
  estado: string;
  preguntas: PreguntaResultado[];
  firmaEmpleado: string;
  nombreConferencista: string;
  firmaConferencista: string;
}

/** Alto de la sección de firmas: título + bloque de `bloqueFirmas`. */
const ALTO_FIRMAS = 14 + 18 + 17 + 4;

/**
 * Dibuja datos del colaborador, resultado, detalle de respuestas y firmas
 * desde `y`. Devuelve la Y siguiente.
 */
export function dibujarResultadoEvaluacion(
  doc: jsPDF,
  d: DatosResultadoEvaluacion,
  y: number
): number {
  // ── Datos del colaborador y de la evaluación ──────────
  const pares: [string, unknown][] = [
    ["Colaborador", d.nombres],
    ["C.C.", d.cedula],
    ["Cargo", d.cargo],
    ["Fecha", formatearFecha(d.fecha, "")],
    ["Evaluación", d.plantillaNombre],
    ["Intento", `${d.intento}${d.tiempo > 0 ? ` · ${formatearNumero(d.tiempo)} min` : ""}`],
  ];
  y = tablaDatos(doc, pares, y);
  // El evento suele ser un texto largo: va en su propio renglón, a todo el
  // ancho, con la etiqueta alineada a las de arriba.
  if (d.evento) {
    y = tablaDatos(doc, [["Evento", d.evento]], y, {
      columnas: 2,
      anchoEtiqueta: anchoContenido(doc) * 0.17,
    });
  }
  y += 5;

  // ── Resultado ─────────────────────────────────────────
  const aprobada = d.estado === "Aprobada";
  const correctas = d.preguntas.filter((q) => q.esCorrecta).length;
  autoTable(doc, {
    ...opcionesTabla(doc, { tamano: 9.5 }),
    startY: y,
    head: [["Resultado", "Puntaje", "Porcentaje", "Respuestas correctas"]],
    body: [
      [
        {
          content: aprobada ? "APROBADA" : "NO APROBADA",
          styles: { fontStyle: "bold" },
        },
        `${formatearNumero(d.puntajeObt, 2)} / ${formatearNumero(d.puntajeMax, 2)}`,
        formatearPorcentaje(d.porcentaje, 2),
        `${correctas} de ${d.preguntas.length}`,
      ],
    ],
    bodyStyles: { halign: "center" },
    // Punto Verde Sirius junto a «APROBADA»: indicador de aprobación (§7.1).
    didDrawCell: (data) => {
      if (aprobada && data.section === "body" && data.column.index === 0) {
        doc.setFillColor(...RGB.VERDE_SIRIUS);
        const ancho = doc.getTextWidth("APROBADA");
        doc.circle(data.cell.x + data.cell.width / 2 - ancho / 2 - 3, data.cell.y + data.cell.height / 2, 1.1, "F");
      }
    },
  });
  y = finTabla(doc) + 6;

  // ── Detalle de respuestas ─────────────────────────────
  const n = d.preguntas.length;
  y = tituloSeccion(doc, `Detalle de respuestas (${n} ${n === 1 ? "pregunta" : "preguntas"})`, y);

  // Cada pregunta puede ocupar dos filas (la respuesta correcta va debajo):
  // las franjas alternas se calculan por pregunta, no por fila.
  const preguntaDeFila: number[] = [];
  const body: RowInput[] = [];
  d.preguntas.forEach((q, i) => {
    const detalles: string[] = [];
    if (!q.esCorrecta) detalles.push(`Respuesta correcta: ${textoPdf(q.respuestaCorrecta) || "-"}`);
    if (q.explicacion) detalles.push(textoPdf(q.explicacion));

    body.push([
      // Con detalle, el N.º abarca las dos filas: así AutoTable las mantiene
      // juntas en el salto de página.
      { content: String(i + 1), rowSpan: detalles.length > 0 ? 2 : 1, styles: { halign: "center" } },
      celdaPdf(q.texto),
      celdaPdf(q.respuestaDada),
      {
        content: q.esCorrecta ? "Correcta" : "Incorrecta",
        styles: { halign: "center", ...estiloResultado(!q.esCorrecta) },
      },
      { content: formatearNumero(q.puntaje, 2), styles: { halign: "center" } },
    ]);
    preguntaDeFila.push(i);

    if (detalles.length > 0) {
      const detalle: CellInput = {
        content: detalles.join(" · "),
        colSpan: 4,
        styles: { fontStyle: "italic", fontSize: 7, textColor: RGB.GRIS_AUXILIAR },
      };
      body.push([detalle]);
      preguntaDeFila.push(i);
    }
  });

  autoTable(doc, {
    ...opcionesTabla(doc),
    startY: y,
    head: [["N.º", "Pregunta", "Respuesta", "Resultado", "Puntaje"]],
    body,
    alternateRowStyles: {},
    columnStyles: {
      0: { cellWidth: 10 },
      2: { cellWidth: 52 },
      3: { cellWidth: 20 },
      4: { cellWidth: 16 },
    },
    didParseCell: (data) => {
      if (data.section !== "body") return;
      const pregunta = preguntaDeFila[data.row.index] ?? 0;
      data.cell.styles.fillColor = pregunta % 2 === 0 ? RGB.AZUL_FILA_PAR : RGB.BLANCO;
    },
  });
  y = finTabla(doc) + 8;

  // ── Firmas ────────────────────────────────────────────
  y = asegurarEspacio(doc, y, ALTO_FIRMAS);
  y = tituloSeccion(doc, "Firmas", y);
  y += 2;
  return bloqueFirmas(
    doc,
    [
      {
        rol: "Colaborador evaluado",
        nombre: d.nombres,
        cargo: d.cedula ? `C.C. ${d.cedula}` : null,
        imagen: d.firmaEmpleado || null,
      },
      {
        rol: "Conferencista / instructor",
        nombre: d.nombreConferencista,
        imagen: d.firmaConferencista || null,
      },
    ],
    y,
    { porFila: 2 }
  );
}
