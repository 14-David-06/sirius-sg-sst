import { NextRequest, NextResponse } from "next/server";
import ExcelJS from "exceljs";
import crypto from "crypto";
import {
  airtableSGSSTConfig,
  getSGSSTUrl,
  getSGSSTHeaders,
} from "@/infrastructure/config/airtableSGSST";
import {
  uploadToS3,
  generateS3Key,
  S3_FOLDERS,
  getContentType,
} from "@/infrastructure/config/awsS3";
import { nombreArchivo } from "@/lib/documentos/listadoMaestro";
import {
  FORMATO_INSPECCION_EPP,
  construirHojaInspeccionEpp,
  type CondicionEPP,
} from "../hojaInspeccionEpp";

// ══════════════════════════════════════════════════════════
// Tipos
// ══════════════════════════════════════════════════════════
interface AirtableRecord {
  id: string;
  fields: Record<string, unknown>;
}

interface AirtableResponse {
  records: AirtableRecord[];
}

// ══════════════════════════════════════════════════════════
// AES Decryption
// ══════════════════════════════════════════════════════════
const AES_SECRET = process.env.AES_SIGNATURE_SECRET || "";

function decryptAES(encryptedStr: string): string {
  const [ivB64, encB64] = encryptedStr.split(":");
  if (!ivB64 || !encB64) throw new Error("Formato de cifrado inválido");

  const key = crypto.createHash("sha256").update(AES_SECRET).digest();
  const iv = Buffer.from(ivB64, "base64");
  const decipher = crypto.createDecipheriv("aes-256-cbc", key, iv);

  let decrypted = decipher.update(encB64, "base64", "utf8");
  decrypted += decipher.final("utf8");

  return decrypted;
}

// ══════════════════════════════════════════════════════════
// Mapeo de campos
// ══════════════════════════════════════════════════════════
const FIELD_TO_CATEGORIA: Record<string, string> = {
  [airtableSGSSTConfig.detalleInspeccionFields.CASCO]: "casco",
  [airtableSGSSTConfig.detalleInspeccionFields.P_AUDITIVA]: "proteccion_auditiva",
  [airtableSGSSTConfig.detalleInspeccionFields.P_VISUAL]: "proteccion_visual",
  [airtableSGSSTConfig.detalleInspeccionFields.P_RESPIRATORIA]: "proteccion_respiratoria",
  [airtableSGSSTConfig.detalleInspeccionFields.ROPA]: "ropa_trabajo",
  [airtableSGSSTConfig.detalleInspeccionFields.GUANTES]: "guantes",
  [airtableSGSSTConfig.detalleInspeccionFields.BOTAS]: "botas_seguridad",
  [airtableSGSSTConfig.detalleInspeccionFields.P_CAIDAS]: "proteccion_caidas",
  [airtableSGSSTConfig.detalleInspeccionFields.OTROS]: "otros",
};

// ══════════════════════════════════════════════════════════
// GET /api/inspecciones-epp/exportar/[id]
// Exporta una inspección específica a Excel
// ══════════════════════════════════════════════════════════
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: inspeccionId } = await params;

    const { inspeccionesFields, detalleInspeccionFields } = airtableSGSSTConfig;

    // ── 1. Obtener datos de la inspección ────────────────
    const inspeccionUrl = `${getSGSSTUrl(airtableSGSSTConfig.inspeccionesTableId)}/${inspeccionId}?returnFieldsByFieldId=true`;
    const inspeccionRes = await fetch(inspeccionUrl, {
      method: "GET",
      headers: getSGSSTHeaders(),
      cache: "no-store",
    });

    if (!inspeccionRes.ok) {
      return NextResponse.json(
        { success: false, message: "Inspección no encontrada" },
        { status: 404 }
      );
    }

    const inspeccionRecord: AirtableRecord = await inspeccionRes.json();
    const idInspeccion = (inspeccionRecord.fields[inspeccionesFields.ID] as string) || inspeccionId;
    const fecha = (inspeccionRecord.fields[inspeccionesFields.FECHA] as string) || "";
    const inspector = (inspeccionRecord.fields[inspeccionesFields.INSPECTOR] as string) || "";
    const detalleIds = (inspeccionRecord.fields[inspeccionesFields.DETALLE_LINK] as string[]) || [];
    
    console.log("Inspección encontrada:", { idInspeccion, fecha, inspector, detalles: detalleIds.length });

    // ── 2. Obtener detalles de empleados ─────────────────
    interface EmpleadoData {
      nombre: string;
      idEmpleado: string;
      condiciones: Record<string, CondicionEPP>;
      observaciones: string;
      firma: string | null; // Descifrada
    }

    const empleados: EmpleadoData[] = [];

    if (detalleIds.length > 0) {
      const filterFormula = `OR(${detalleIds.map((id) => `RECORD_ID()='${id}'`).join(",")})`;
      const detalleUrl = getSGSSTUrl(airtableSGSSTConfig.detalleInspeccionTableId);
      const detalleParams = new URLSearchParams({
        filterByFormula: filterFormula,
        maxRecords: "100",
        returnFieldsByFieldId: "true",
      });

      const detalleRes = await fetch(`${detalleUrl}?${detalleParams.toString()}`, {
        method: "GET",
        headers: getSGSSTHeaders(),
        cache: "no-store",
      });

      if (detalleRes.ok) {
        const detalleData: AirtableResponse = await detalleRes.json();

        for (const record of detalleData.records) {
          const f = record.fields;
          const condiciones: Record<string, CondicionEPP> = {};

          for (const [fieldId, categoria] of Object.entries(FIELD_TO_CATEGORIA)) {
            condiciones[categoria] = (f[fieldId] as CondicionEPP) || null;
          }

          // Descifrar firma del empleado si existe
          let firmaDescifrada: string | null = null;
          const firmaHash = f[detalleInspeccionFields.FIRMA] as string | undefined;
          if (firmaHash && AES_SECRET) {
            try {
              const decrypted = decryptAES(firmaHash);
              const firmaData = JSON.parse(decrypted);
              firmaDescifrada = firmaData.signature;
            } catch (err) {
              console.error("Error descifrando firma:", err);
            }
          }

          empleados.push({
            nombre: (f[detalleInspeccionFields.NOMBRE] as string) || "",
            idEmpleado: (f[detalleInspeccionFields.ID_EMPLEADO] as string) || "",
            condiciones,
            observaciones: (f[detalleInspeccionFields.OBSERVACIONES] as string) || "",
            firma: firmaDescifrada,
          });
        }
      }
    }

    console.log("Empleados encontrados para exportar:", empleados.length);

    // ── 3. Crear Excel ───────────────────────────────────
    const wb = new ExcelJS.Workbook();
    wb.creator = "Sirius SG-SST";
    wb.created = new Date();

    const ws = wb.addWorksheet("Inspección EPP");
    construirHojaInspeccionEpp(wb, ws, {
      fecha,
      inspector,
      consecutivo: idInspeccion,
      conFirma: true,
      empleados,
    });
    // Trece columnas con firma: se conserva el papel oficio que ya usaba.
    ws.pageSetup.paperSize = 5 as ExcelJS.PageSetup["paperSize"];

    // ── Generar buffer ───────────────────────────────────
    const buffer = await wb.xlsx.writeBuffer();
    const filename = nombreArchivo(FORMATO_INSPECCION_EPP, "xlsx", idInspeccion);

    // ── Subir a S3 ───────────────────────────────────────
    let s3Url: string | null = null;
    try {
      const s3Key = generateS3Key(S3_FOLDERS.INSPECCION_EPP, filename, new Date());
      const result = await uploadToS3(
        s3Key,
        Buffer.from(buffer as ArrayBuffer),
        getContentType(filename)
      );
      s3Url = result.url;
      console.log("Archivo subido a S3:", s3Url);
    } catch (s3Error) {
      console.error("Error subiendo a S3 (continuando sin guardar):", s3Error);
      // No fallamos si S3 falla, solo no guardamos la URL
    }

    // ── Actualizar registro en Airtable ──────────────────
    if (s3Url) {
      try {
        const { inspeccionesFields } = airtableSGSSTConfig;
        const updateUrl = `${getSGSSTUrl(airtableSGSSTConfig.inspeccionesTableId)}/${inspeccionId}`;
        
        const updatePayload = {
          fields: {
            [inspeccionesFields.URL_DOCUMENTO]: s3Url,
            [inspeccionesFields.FECHA_EXPORTACION]: new Date().toISOString(),
          },
        };

        const updateRes = await fetch(updateUrl, {
          method: "PATCH",
          headers: getSGSSTHeaders(),
          body: JSON.stringify(updatePayload),
        });

        if (!updateRes.ok) {
          console.error("Error actualizando Airtable:", await updateRes.text());
        } else {
          console.log("Registro de inspección actualizado con URL del documento");
        }
      } catch (airtableError) {
        console.error("Error actualizando Airtable:", airtableError);
      }
    }

    return new NextResponse(buffer, {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
        "X-S3-Url": s3Url || "",
      },
    });
  } catch (error) {
    console.error("Error en POST /api/inspecciones-epp/exportar/[id]:", error);
    return NextResponse.json(
      { success: false, message: "Error al generar el archivo Excel" },
      { status: 500 }
    );
  }
}
