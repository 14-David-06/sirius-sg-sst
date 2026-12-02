// ══════════════════════════════════════════════════════════
// Use Case: Generar Documento Unificado PDF
// Combina en un solo PDF:
//   Página 1     → Constancia de inducción/reinducción
//   Página 2..N  → Evaluación con respuestas del usuario y calificación
//   Última pág.  → Certificado con estilo acta COPASST y firmas
// ══════════════════════════════════════════════════════════

import jsPDF from "jspdf";
import autoTable, { type CellInput, type RowInput } from "jspdf-autotable";
import { decryptAES } from "@/lib/firmaCrypto";
import {
  RGB,
  formatearFecha,
  formatearHora,
  formatearNumero,
  formatearPorcentaje,
} from "@/lib/documentos/estandar";
import { FORMATOS } from "@/lib/documentos/listadoMaestro";
import {
  MARGEN_X,
  Y_CONTENIDO,
  anchoContenido,
  aplicarMembreteYPie,
  asegurarEspacio,
  bloqueFirmas,
  celdaPdf,
  estiloResultado,
  finTabla,
  nuevaPagina,
  opcionesTabla,
  parrafo,
  tablaDatos,
  textoPdf,
  tituloSeccion,
} from "@/lib/documentos/pdf";
import { induccionesRepository } from "@/infrastructure/repositories/airtableInduccionesRepository";
import {
  extractS3KeyFromUrl,
  readJsonFromS3,
  uploadToS3,
} from "@/infrastructure/config/awsS3";
import { induccionesModuleConfig } from "@/infrastructure/config/airtableInducciones";
import type { RegistroInduccion } from "@/shared/types/inducciones";
import { leerDetalleEvaluacion } from "@/lib/inducciones/evaluacion";

// ── Tipos de entrada ────────────────────────────────────────

export interface ConstanciaInput {
  fechaRealizacion: string;
  lugarRealizacion: string;
  horaInicio: string;
  horaFin: string;
  responsableSST: string;
  // Rol de quien presentó la inducción cuando no es el responsable SST (ej. "Capacitadora")
  rolPresentador?: string;
  observaciones?: string;
  temas: Record<string, boolean>;
}

export interface RespuestaDetalleInput {
  orden: number;
  pregunta: string;
  opciones: string[];
  respuestaUsuario: string;
  respuestaCorrecta: string;
  esCorrecta: boolean;
  puntajeAsignado: number;
  puntajeObtenido: number;
}

export interface EvaluacionInput {
  puntaje: number;
  puntajeObtenido: number;
  puntajeMaximo: number;
  aprobada: boolean;
  detalle: RespuestaDetalleInput[];
}

interface DocumentoUnificadoSnapshot {
  constancia: ConstanciaInput;
  evaluacion: EvaluacionInput | null;
  firmaEmpleadoDataUrl: string | null;
  createdAt: string;
}

// ── Etiquetas legibles de los temas de la constancia ────────
const TEMAS_SECCIONES: Array<{ titulo: string; items: Array<[string, string]> }> = [
  {
    titulo: "Administrativo",
    items: [
      ["responsabilidadEmpleado", "Responsabilidad del empleado"],
      ["reglamentoInterno", "Reglamento interno de trabajo"],
      ["afiliacionSeguridad", "Afiliación a seguridad social"],
      ["protocoloActividades", "Protocolo de actividades"],
      ["pqrs", "PQRS"],
      ["deberesDerechos", "Deberes y derechos"],
    ],
  },
  {
    titulo: "Seguridad y Salud en el Trabajo",
    items: [
      ["reglamentoHigiene", "Reglamento de higiene y seguridad"],
      ["descripcionSGSST", "Descripción del SG-SST"],
      ["epp", "Elementos de protección personal (EPP)"],
      ["politicasObjetivos", "Políticas y objetivos"],
      ["politicaNoAlcohol", "Política no alcohol, tabaco y drogas"],
      ["politicaVial", "Política de seguridad vial"],
      ["politicaAmbiental", "Política ambiental"],
      ["politicaAcoso", "Política de acoso laboral"],
      ["politicaEPP", "Política de EPP"],
      ["matrizIPVRDC", "Matriz IPVRDC"],
      ["identificacionRiesgos", "Identificación de riesgos"],
      ["copasst", "COPASST"],
      ["cocolab", "Comité de convivencia laboral"],
      ["definicionAcoso", "Definición de acoso laboral"],
      ["riesgosHerramientas", "Riesgos de herramientas"],
      ["planEmergencia", "Plan de emergencia"],
      ["brigadas", "Brigadas de emergencia"],
      ["procedimientoAccidente", "Procedimiento ante accidente"],
      ["reporteActos", "Reporte de actos y condiciones inseguras"],
      ["procedimientoEmergencia", "Procedimiento de emergencia"],
    ],
  },
  {
    titulo: "Medio Ambiente",
    items: [
      ["aspectosAmbientales", "Aspectos ambientales"],
      ["controlDerrames", "Control de derrames"],
      ["reporteIncendios", "Reporte de incendios"],
    ],
  },
];

function etiquetasPresentador(rol?: string) {
  if (!rol) {
    return {
      campo: "Responsable SST:",
      firma: "Firma responsable SST:",
      cargo: "Responsable SG-SST",
      pendiente: "Pendiente firma responsable SST",
    };
  }
  return {
    campo: `${rol}:`,
    firma: `Firma ${rol.toLowerCase()}:`,
    cargo: rol,
    pendiente: `Pendiente firma ${rol.toLowerCase()}`,
  };
}

function extraerFirmaDataUrl(valor?: string | null): string | null {
  if (!valor) return null;
  if (valor.startsWith("data:image/")) return valor;

  try {
    const parsed = JSON.parse(decryptAES(valor)) as { signature?: string };
    return parsed.signature && parsed.signature.startsWith("data:image/") ? parsed.signature : null;
  } catch {
    return null;
  }
}

// ── Formato FT-SST-025 (PRC-SST-001 v02) ────────────────────
// Un solo documento con tres partes. El membrete lleva el título de la parte
// que muestra cada página; la constancia usa el título del Listado Maestro.
const FORMATO = FORMATOS.INDUCCION;
const TITULO_EVALUACION = "Resultado de la Evaluación de Inducción";
const TITULO_CERTIFICADO = "Certificado de Inducción y/o Reinducción";

/** Alto del recuadro de firma en el certificado. */
const ALTO_FIRMA_CERTIFICADO = 28;

/** Hora de 24 horas; si el valor guardado no se reconoce, se deja tal cual. */
function hora(valor?: string | null): string {
  return formatearHora(valor, "") || textoPdf(valor) || "-";
}

/** Sin decimales si el valor es entero (90 %), con uno si no (87,5 %). */
function decimales(n: number): number {
  return Number.isInteger(n) ? 0 : 1;
}

function sinDosPuntos(etiqueta: string): string {
  return etiqueta.replace(/:\s*$/, "");
}

// ══════════════════════════════════════════════════════════
// Página 1: Constancia
// ══════════════════════════════════════════════════════════
function dibujarConstancia(pdf: jsPDF, registro: RegistroInduccion, constancia: ConstanciaInput): void {
  const tipoTexto = registro.tipo === "Induccion" ? "Inducción" : "Reinducción";
  const presentador = etiquetasPresentador(constancia.rolPresentador);

  let y = tablaDatos(
    pdf,
    [
      ["Colaborador", registro.nombreEmpleado],
      ["Documento", registro.numeroDocumento],
      ["Cargo", registro.cargo],
      ["Tipo", tipoTexto],
      ["Fecha de realización", formatearFecha(constancia.fechaRealizacion || registro.fechaRealizacion, "")],
      ["Lugar", constancia.lugarRealizacion],
      ["Hora de inicio", hora(constancia.horaInicio)],
      ["Hora de fin", hora(constancia.horaFin)],
      [sinDosPuntos(presentador.campo), constancia.responsableSST || registro.responsableSST],
      ["ID inducción", registro.idInduccion],
    ],
    Y_CONTENIDO
  );
  y += 6;

  y = tituloSeccion(pdf, "Temas tratados durante la inducción / reinducción", y);

  const CW = anchoContenido(pdf);
  const anchoTratado = 16;
  const anchoTema = CW / 2 - anchoTratado;

  const celdasTema = ([key, label]: [string, string]): RowInput => {
    const marcado = constancia.temas?.[key] !== false;
    return [
      celdaPdf(label),
      { content: marcado ? "Sí" : "No", styles: { halign: "center", ...estiloResultado(!marcado) } },
    ];
  };

  for (const seccion of TEMAS_SECCIONES) {
    const mitad = Math.ceil(seccion.items.length / 2);
    const filas: RowInput[] = [];
    for (let i = 0; i < mitad; i++) {
      const izquierda = seccion.items[i];
      const derecha = seccion.items[i + mitad];
      filas.push([
        ...(celdasTema(izquierda) as CellInput[]),
        ...(derecha ? (celdasTema(derecha) as CellInput[]) : [{ content: "", colSpan: 2 }]),
      ]);
    }

    y = asegurarEspacio(pdf, y, 20);
    autoTable(pdf, {
      ...opcionesTabla(pdf),
      startY: y,
      head: [[{ content: seccion.titulo, colSpan: 4, styles: { halign: "left" } }]],
      body: filas,
      columnStyles: {
        0: { cellWidth: anchoTema },
        1: { cellWidth: anchoTratado },
        2: { cellWidth: anchoTema },
        3: { cellWidth: anchoTratado },
      },
    });
    y = finTabla(pdf) + 3;
  }

  if (constancia.observaciones?.trim()) {
    y += 3;
    y = tituloSeccion(pdf, "Observaciones", y);
    parrafo(pdf, constancia.observaciones.trim(), y);
  }
}

// ══════════════════════════════════════════════════════════
// Página 2..N: Evaluación con respuestas
// Devuelve la página donde empieza.
// ══════════════════════════════════════════════════════════
function dibujarEvaluacion(pdf: jsPDF, evaluacion: EvaluacionInput): number {
  let y = nuevaPagina(pdf);
  const pagina = pdf.getNumberOfPages();

  const aprobada = evaluacion.aprobada;
  autoTable(pdf, {
    ...opcionesTabla(pdf, { tamano: 9.5 }),
    startY: y,
    head: [["Estado", "Calificación", "Puntaje obtenido"]],
    body: [[
      { content: aprobada ? "Aprobada" : "No aprobada", styles: { fontStyle: "bold" } },
      formatearPorcentaje(evaluacion.puntaje, decimales(evaluacion.puntaje)),
      `${formatearNumero(evaluacion.puntajeObtenido, decimales(evaluacion.puntajeObtenido))} / ` +
        formatearNumero(evaluacion.puntajeMaximo, decimales(evaluacion.puntajeMaximo)),
    ]],
    bodyStyles: { halign: "center" },
  });
  y = finTabla(pdf) + 6;

  y = tituloSeccion(pdf, "Respuestas del colaborador", y);

  const detalleOrdenado = [...evaluacion.detalle].sort((a, b) => a.orden - b.orden);

  // Una pregunta incorrecta ocupa dos filas (la respuesta correcta va debajo):
  // las franjas alternas se calculan por pregunta.
  const preguntaDeFila: number[] = [];
  const body: RowInput[] = [];
  detalleOrdenado.forEach((item, i) => {
    body.push([
      // Si es incorrecta, el N.º abarca también la fila de la respuesta
      // correcta: así AutoTable no las separa en el salto de página.
      { content: String(i + 1), rowSpan: item.esCorrecta ? 1 : 2, styles: { halign: "center" } },
      celdaPdf(item.pregunta),
      celdaPdf(item.respuestaUsuario),
      {
        content: item.esCorrecta ? "Correcta" : "Incorrecta",
        styles: { halign: "center", ...estiloResultado(!item.esCorrecta) },
      },
    ]);
    preguntaDeFila.push(i);
    if (!item.esCorrecta) {
      body.push([
        {
          content: `Respuesta correcta: ${celdaPdf(item.respuestaCorrecta)}`,
          colSpan: 3,
          styles: { fontStyle: "italic", fontSize: 7.5, textColor: RGB.GRIS_AUXILIAR },
        },
      ]);
      preguntaDeFila.push(i);
    }
  });

  autoTable(pdf, {
    ...opcionesTabla(pdf),
    startY: y,
    head: [["N.º", "Pregunta", "Respuesta del colaborador", "Resultado"]],
    body,
    alternateRowStyles: {},
    columnStyles: {
      0: { cellWidth: 10 },
      2: { cellWidth: 60 },
      3: { cellWidth: 22 },
    },
    didParseCell: (data) => {
      if (data.section !== "body") return;
      const pregunta = preguntaDeFila[data.row.index] ?? 0;
      data.cell.styles.fillColor = pregunta % 2 === 0 ? RGB.AZUL_FILA_PAR : RGB.BLANCO;
    },
  });

  return pagina;
}

// ══════════════════════════════════════════════════════════
// Última página: Certificado y firmas
// Devuelve la página donde empieza.
// ══════════════════════════════════════════════════════════
function dibujarCertificado(
  pdf: jsPDF,
  registro: RegistroInduccion,
  firmaEmpleadoDataUrl: string | null,
  firmaResponsableDataUrl: string | null,
  rolPresentador?: string
): number {
  const etiquetas = etiquetasPresentador(rolPresentador);
  let y = nuevaPagina(pdf);
  const pagina = pdf.getNumberOfPages();

  const tipoTexto = registro.tipo === "Induccion" ? "inducción" : "reinducción";
  const textoPrincipal =
    `Se certifica que ${registro.nombreEmpleado.toUpperCase()}, identificado(a) con documento ` +
    `${registro.numeroDocumento}, completó satisfactoriamente la ${tipoTexto} en Seguridad y Salud ` +
    `en el Trabajo (SG-SST), en el cargo ${registro.cargo}.`;

  y = parrafo(pdf, textoPrincipal, y, { tamano: 10, color: RGB.NEGRO });
  y += 3;

  const puntaje = registro.puntajeEvaluacion ?? 0;
  y = tablaDatos(
    pdf,
    [
      ["ID inducción", registro.idInduccion],
      ["Tipo", registro.tipo === "Induccion" ? "Inducción" : "Reinducción"],
      ["Fecha de realización", formatearFecha(registro.fechaRealizacion, "")],
      ["Fecha de vencimiento", formatearFecha(registro.fechaVencimiento, "")],
      [sinDosPuntos(etiquetas.campo), registro.responsableSST],
      ["Evaluación", `${formatearPorcentaje(puntaje, decimales(puntaje))} · ${registro.estadoEvaluacion || "-"}`],
    ],
    y
  );
  y += 8;

  // Título y firmas en la misma página.
  y = asegurarEspacio(pdf, y, 14 + ALTO_FIRMA_CERTIFICADO + 17);
  y = tituloSeccion(pdf, "Firmas", y);
  y += 2;

  const firmas: [string | null, string][] = [
    [firmaEmpleadoDataUrl, "Pendiente de firma"],
    [firmaResponsableDataUrl, etiquetas.pendiente],
  ];
  bloqueFirmas(
    pdf,
    [
      {
        rol: "Colaborador",
        nombre: registro.nombreEmpleado,
        cargo: `C.C. ${registro.numeroDocumento}`,
        imagen: firmaEmpleadoDataUrl,
      },
      {
        rol: etiquetas.cargo,
        nombre: registro.responsableSST,
        imagen: firmaResponsableDataUrl,
      },
    ],
    y,
    { porFila: 2, altoFirma: ALTO_FIRMA_CERTIFICADO }
  );

  // Donde falta la imagen, el recuadro dice qué firma está pendiente.
  // Misma geometría que `bloqueFirmas`: dos columnas separadas 6 mm.
  const ancho = (anchoContenido(pdf) - 6) / 2;
  firmas.forEach(([imagen, pendiente], j) => {
    if (imagen) return;
    pdf.setFont("helvetica", "italic");
    pdf.setFontSize(8);
    pdf.setTextColor(...RGB.GRIS_AUXILIAR);
    pdf.text(textoPdf(pendiente), MARGEN_X + j * (ancho + 6) + ancho / 2, y + ALTO_FIRMA_CERTIFICADO / 2 + 1, {
      align: "center",
    });
  });

  return pagina;
}

/**
 * Arma el PDF del FT-SST-025 (constancia + evaluación + certificado) con el
 * membrete y el pie institucionales. No sube nada: eso lo hace el caso de uso.
 */
export function construirDocumentoUnificadoPdf(
  registro: RegistroInduccion,
  constancia: ConstanciaInput,
  evaluacion: EvaluacionInput | null,
  firmaEmpleadoDataUrl: string | null,
  firmaResponsableDataUrl: string | null
): Buffer {
  const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "letter", compress: true });

  dibujarConstancia(pdf, registro, constancia);

  let paginaEvaluacion = Number.POSITIVE_INFINITY;
  if (evaluacion && Array.isArray(evaluacion.detalle) && evaluacion.detalle.length > 0) {
    paginaEvaluacion = dibujarEvaluacion(pdf, evaluacion);
  }

  const paginaCertificado = dibujarCertificado(
    pdf,
    registro,
    firmaEmpleadoDataUrl,
    firmaResponsableDataUrl,
    constancia.rolPresentador
  );

  aplicarMembreteYPie(pdf, FORMATO, {
    titulo: (p) =>
      p >= paginaCertificado
        ? TITULO_CERTIFICADO
        : p >= paginaEvaluacion
          ? TITULO_EVALUACION
          : FORMATO.titulo,
  });

  return Buffer.from(pdf.output("arraybuffer"));
}

/**
 * Key determinística del snapshot por inducción (sin timestamp) para poder
 * recuperarlo en la regeneración aunque el campo no exista en Airtable.
 */
function snapshotS3Key(idInduccion: string): string {
  return `${induccionesModuleConfig.s3PrefixCertificados}/snapshots/${idInduccion}.json`;
}

async function guardarSnapshotDocumento(
  registro: RegistroInduccion,
  snapshot: DocumentoUnificadoSnapshot
): Promise<string> {
  const key = snapshotS3Key(registro.idInduccion);
  const body = Buffer.from(JSON.stringify(snapshot, null, 2), "utf-8");
  const { url } = await uploadToS3(key, body, "application/json");
  return url;
}

// ══════════════════════════════════════════════════════════
// Use Case principal (generación inicial)
// ══════════════════════════════════════════════════════════
export async function generarDocumentoUnificado(
  idInduccion: string,
  constancia: ConstanciaInput,
  evaluacion: EvaluacionInput | null,
  firmaEmpleadoDataUrl?: string | null,
  firmaResponsableSSTDataUrl?: string | null,
  guardarSnapshot: boolean = true
): Promise<{ documentoUrl: string; registro: RegistroInduccion }> {
  const registro = await induccionesRepository.obtenerRegistroPorIdInduccion(idInduccion);

  if (!registro) {
    throw new Error("Inducción no encontrada");
  }

  // La evaluación aprobada y calificada en el servidor manda sobre la que trae el cliente
  const evaluacionGuardada =
    registro.estadoEvaluacion === "Aprobada" ? leerDetalleEvaluacion(registro.detalleEvaluacion) : null;
  const evaluacionFinal: EvaluacionInput | null = evaluacionGuardada ?? evaluacion;

  const firmaEmpleadoFinal =
    firmaEmpleadoDataUrl || extraerFirmaDataUrl(registro.firmaUrl) || null;
  const firmaResponsableFinal =
    firmaResponsableSSTDataUrl || extraerFirmaDataUrl(registro.firmaResponsableSST) || null;

  const pdfBuffer = construirDocumentoUnificadoPdf(
    registro,
    constancia,
    evaluacionFinal,
    firmaEmpleadoFinal,
    firmaResponsableFinal
  );
  const s3Key = `${induccionesModuleConfig.s3PrefixCertificados}/${registro.idInduccion}-${Date.now()}.pdf`;
  const { url: documentoUrl } = await uploadToS3(s3Key, pdfBuffer, "application/pdf");

  let documentoSnapshotUrl: string | undefined;
  if (guardarSnapshot) {
    documentoSnapshotUrl = await guardarSnapshotDocumento(registro, {
      constancia,
      evaluacion: evaluacionFinal,
      firmaEmpleadoDataUrl: firmaEmpleadoFinal,
      createdAt: new Date().toISOString(),
    });
  }

  const registroActualizado = await induccionesRepository.actualizarRegistro(registro.id!, {
    certificadoUrl: documentoUrl,
    documentoSnapshotUrl,
    fechaExportacion: new Date().toISOString(),
  });

  return { documentoUrl, registro: registroActualizado };
}

// ══════════════════════════════════════════════════════════
// Regeneración (cuando firma responsable SST)
// ══════════════════════════════════════════════════════════
export async function regenerarDocumentoConFirmaResponsable(
  idInduccion: string,
  firmaResponsableSSTDataUrl: string
): Promise<{ documentoUrl: string; registro: RegistroInduccion }> {
  const registro = await induccionesRepository.obtenerRegistroPorIdInduccion(idInduccion);

  if (!registro) {
    throw new Error("Inducción no encontrada");
  }

  // Recupera el snapshot: usa el campo de Airtable si existe; si no, la key determinística por inducción.
  let snapshotKey: string | null = null;

  if (registro.documentoSnapshotUrl) {
    snapshotKey = extractS3KeyFromUrl(registro.documentoSnapshotUrl);
  } else {
    snapshotKey = snapshotS3Key(registro.idInduccion);
  }

  if (!snapshotKey) {
    throw new Error(
      "No se pudo determinar la ubicación del snapshot del documento. El colaborador debe firmar primero."
    );
  }

  let snapshot: DocumentoUnificadoSnapshot | null = null;
  try {
    snapshot = await readJsonFromS3<DocumentoUnificadoSnapshot>(snapshotKey);
  } catch {
    throw new Error(
      "No se encontró el snapshot del documento para regenerar el PDF. El colaborador debe firmar primero."
    );
  }

  if (!snapshot) {
    throw new Error(
      "El snapshot del documento está vacío. El colaborador debe firmar primero."
    );
  }

  // Airtable manda sobre el snapshot: una corrección hecha en la constancia después de la firma debe llegar al PDF
  const constanciaAirtable = await induccionesRepository.obtenerConstanciaPorInduccion(idInduccion);
  const constancia: ConstanciaInput = constanciaAirtable
    ? {
        ...snapshot.constancia,
        fechaRealizacion: constanciaAirtable.fechaRealizacion || snapshot.constancia.fechaRealizacion,
        lugarRealizacion: constanciaAirtable.lugarRealizacion || snapshot.constancia.lugarRealizacion,
        horaInicio: constanciaAirtable.horaInicio || snapshot.constancia.horaInicio,
        horaFin: constanciaAirtable.horaFin || snapshot.constancia.horaFin,
        responsableSST: constanciaAirtable.responsableSST || snapshot.constancia.responsableSST,
      }
    : snapshot.constancia;

  return generarDocumentoUnificado(
    idInduccion,
    constancia,
    snapshot.evaluacion,
    snapshot.firmaEmpleadoDataUrl,
    firmaResponsableSSTDataUrl,
    false
  );
}
