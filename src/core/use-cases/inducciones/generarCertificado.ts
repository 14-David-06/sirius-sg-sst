// ══════════════════════════════════════════════════════════
// Use Case: Generar Certificado PDF
// Genera certificado de inducción y lo sube a S3
// ══════════════════════════════════════════════════════════

import jsPDF from "jspdf";
import { RGB, formatearFecha, formatearPorcentaje } from "@/lib/documentos/estandar";
import { FORMATOS } from "@/lib/documentos/listadoMaestro";
import {
  Y_CONTENIDO,
  aplicarMembreteYPie,
  asegurarEspacio,
  bloqueFirmas,
  parrafo,
  tablaDatos,
  textoPdf,
} from "@/lib/documentos/pdf";
import { induccionesRepository } from "@/infrastructure/repositories/airtableInduccionesRepository";
import { uploadToS3 } from "@/infrastructure/config/awsS3";
import { induccionesModuleConfig } from "@/infrastructure/config/airtableInducciones";
import type { RegistroInduccion } from "@/shared/types/inducciones";

/**
 * Arma el certificado (parte del FT-SST-025) con membrete y pie
 * institucionales (PRC-SST-001 v02). No sube nada: eso lo hace el caso de uso.
 *
 * Conserva la hoja horizontal y el cuerpo centrado de diploma, pero sin los
 * bordes dorados ni la marca de agua: §7.1 no admite colores fuera de la
 * paleta y el membrete ya identifica el documento.
 */
export function construirCertificadoPdf(registro: RegistroInduccion): Buffer {
  const pdf = new jsPDF({
    orientation: "landscape",
    unit: "mm",
    format: "letter",
    compress: true,
  });

  const pageWidth = pdf.internal.pageSize.getWidth();
  const centro = pageWidth / 2;
  const tipoTexto = registro.tipo === "Induccion" ? "inducción" : "reinducción";

  let y = Y_CONTENIDO + 6;

  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(12);
  pdf.setTextColor(...RGB.NEGRO);
  pdf.text("Se certifica que", centro, y, { align: "center" });

  y += 11;
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(20);
  pdf.text(textoPdf(registro.nombreEmpleado.toUpperCase()), centro, y, { align: "center" });

  y += 7;
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(10);
  pdf.setTextColor(...RGB.GRIS_AUXILIAR);
  pdf.text(`C.C. ${textoPdf(registro.numeroDocumento)}`, centro, y, { align: "center" });

  y += 11;
  pdf.setFontSize(12);
  pdf.setTextColor(...RGB.NEGRO);
  pdf.text(`ha completado satisfactoriamente la ${tipoTexto} en`, centro, y, { align: "center" });

  y += 8;
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(13);
  pdf.text("SEGURIDAD Y SALUD EN EL TRABAJO", centro, y, { align: "center" });

  y += 9;
  const pares: [string, unknown][] = [
    ["Cargo", registro.cargo],
    ["Fecha", formatearFecha(registro.fechaRealizacion, "")],
    ["ID inducción", registro.idInduccion],
    ["Responsable SST", registro.responsableSST],
  ];
  if (registro.puntajeEvaluacion !== null && registro.puntajeEvaluacion !== undefined) {
    pares.push(["Evaluación", `${formatearPorcentaje(registro.puntajeEvaluacion, Number.isInteger(registro.puntajeEvaluacion) ? 0 : 1)} · ${registro.estadoEvaluacion || "-"}`]);
  }
  pares.push(["Vigencia hasta", formatearFecha(registro.fechaVencimiento, "")]);
  y = tablaDatos(pdf, pares, y);

  y += 4;
  y = parrafo(
    pdf,
    "Este certificado ha sido generado digitalmente por el Sistema de Gestión SG-SST.",
    y,
    { tamano: 8, estilo: "italic", color: RGB.GRIS_AUXILIAR }
  );

  // Firma del responsable SST, centrada y del ancho de una firma normal.
  y = asegurarEspacio(pdf, y + 4, 18 + 17);
  bloqueFirmas(
    pdf,
    [{ rol: "Responsable SST", nombre: registro.responsableSST }],
    y,
    { margenX: (pageWidth - 90) / 2 }
  );

  aplicarMembreteYPie(pdf, FORMATOS.INDUCCION, {
    titulo: "Certificado de Inducción y/o Reinducción",
  });

  return Buffer.from(pdf.output("arraybuffer"));
}

/**
 * Genera un certificado PDF para una inducción completada
 * @deprecated Usar generarDocumentoUnificado en su lugar (incluye constancia + evaluación + certificado)
 */
export async function generarCertificado(
  idInduccion: string
): Promise<{ certificadoUrl: string; registro: RegistroInduccion }> {
  // 1. Obtener el registro de inducción
  const registro = await induccionesRepository.obtenerRegistroPorIdInduccion(idInduccion);

  if (!registro) {
    throw new Error("Inducción no encontrada");
  }

  // 2. Validar que la inducción esté completada
  if (registro.estado !== "Completada") {
    throw new Error("Solo se pueden generar certificados para inducciones completadas");
  }

  // 3. Si ya tiene certificado, retornarlo
  if (registro.certificadoUrl) {
    return {
      certificadoUrl: registro.certificadoUrl,
      registro,
    };
  }

  // 4. Crear el PDF
  const pdfBuffer = construirCertificadoPdf(registro);

  // 6. Subir a S3
  const s3Key = `${induccionesModuleConfig.s3PrefixCertificados}/${registro.idInduccion}-${Date.now()}.pdf`;
  const { url: certificadoUrl } = await uploadToS3(s3Key, pdfBuffer, "application/pdf");

  // 7. Actualizar registro con URL del certificado
  const registroActualizado = await induccionesRepository.actualizarRegistro(registro.id!, {
    certificadoUrl,
    fechaExportacion: new Date().toISOString(),
  });

  return {
    certificadoUrl,
    registro: registroActualizado,
  };
}
