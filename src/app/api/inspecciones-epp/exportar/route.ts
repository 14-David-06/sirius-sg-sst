import { NextRequest, NextResponse } from "next/server";
import ExcelJS from "exceljs";
import {
  airtableSGSSTConfig,
  getSGSSTUrl,
  getSGSSTHeaders,
} from "@/infrastructure/config/airtableSGSST";
import { nombreArchivo } from "@/lib/documentos/listadoMaestro";
import {
  FORMATO_INSPECCION_EPP,
  construirHojaInspeccionEpp,
  type CondicionEPP,
} from "./hojaInspeccionEpp";

// ══════════════════════════════════════════════════════════
// Tipos
// ══════════════════════════════════════════════════════════
interface InspeccionEmpleadoPayload {
  empleadoId: string;
  idEmpleado: string;
  nombreCompleto: string;
  condiciones: Record<string, CondicionEPP>;
  observaciones: string;
  firma?: string; // Base64 data URL de la firma
}

interface InspeccionPayload {
  fechaInspeccion: string;
  inspector: string;
  inspecciones: InspeccionEmpleadoPayload[];
}

interface AirtableRecord {
  id: string;
  fields: Record<string, unknown>;
}

interface AirtableResponse {
  records: AirtableRecord[];
}

// Mapeo inverso de field IDs a nombres de categorías  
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
// POST /api/inspecciones-epp/exportar
//
// Genera archivo Excel (.xlsx) con el formato de inspección EPP
// ══════════════════════════════════════════════════════════
export async function POST(request: NextRequest) {
  try {
    const payload: InspeccionPayload = await request.json();

    // Validaciones
    if (!payload.inspecciones || payload.inspecciones.length === 0) {
      return NextResponse.json(
        { success: false, message: "No hay datos para exportar" },
        { status: 400 }
      );
    }

    // ── Crear workbook ───────────────────────────────────
    const wb = new ExcelJS.Workbook();
    wb.creator = "Sirius SG-SST";
    wb.created = new Date();

    const ws = wb.addWorksheet("Inspección EPP");
    construirHojaInspeccionEpp(wb, ws, {
      fecha: payload.fechaInspeccion,
      inspector: payload.inspector,
      conFirma: true,
      empleados: payload.inspecciones.map((insp) => ({
        nombre: insp.nombreCompleto,
        condiciones: insp.condiciones,
        observaciones: insp.observaciones,
        firma: insp.firma,
      })),
    });

    // ── Generar buffer y responder ───────────────────────
    const buffer = await wb.xlsx.writeBuffer();

    const filename = nombreArchivo(FORMATO_INSPECCION_EPP, "xlsx", payload.fechaInspeccion);

    return new NextResponse(buffer, {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("Error en POST /api/inspecciones-epp/exportar:", error);
    return NextResponse.json(
      { success: false, message: "Error al generar el archivo Excel" },
      { status: 500 }
    );
  }
}

// ══════════════════════════════════════════════════════════
// GET /api/inspecciones-epp/exportar
//
// Genera Excel con TODAS las inspecciones desde Airtable
// ══════════════════════════════════════════════════════════
export async function GET() {
  try {
    const { inspeccionesFields, detalleInspeccionFields } = airtableSGSSTConfig;

    // 1. Obtener todas las inspecciones
    const inspeccionesUrl = getSGSSTUrl(airtableSGSSTConfig.inspeccionesTableId);
    const inspeccionesParams = new URLSearchParams({
      "sort[0][field]": inspeccionesFields.FECHA,
      "sort[0][direction]": "desc",
      maxRecords: "100",
      returnFieldsByFieldId: "true",
    });

    const inspeccionesRes = await fetch(`${inspeccionesUrl}?${inspeccionesParams.toString()}`, {
      method: "GET",
      headers: getSGSSTHeaders(),
      cache: "no-store",
    });

    if (!inspeccionesRes.ok) {
      return NextResponse.json(
        { success: false, message: "Error obteniendo inspecciones" },
        { status: 500 }
      );
    }

    const inspeccionesData: AirtableResponse = await inspeccionesRes.json();

    if (inspeccionesData.records.length === 0) {
      return NextResponse.json(
        { success: false, message: "No hay inspecciones para exportar" },
        { status: 400 }
      );
    }

    // 2. Crear workbook con múltiples hojas (una por inspección)
    const wb = new ExcelJS.Workbook();
    wb.creator = "Sirius SG-SST";
    wb.created = new Date();

    for (const inspeccion of inspeccionesData.records) {
      const idInspeccion = (inspeccion.fields[inspeccionesFields.ID] as string) || "Sin ID";
      const fecha = (inspeccion.fields[inspeccionesFields.FECHA] as string) || "";
      const inspector = (inspeccion.fields[inspeccionesFields.INSPECTOR] as string) || "";
      const detalleIds = (inspeccion.fields[inspeccionesFields.DETALLE_LINK] as string[]) || [];

      // Obtener detalles de esta inspección
      const empleados: InspeccionEmpleadoPayload[] = [];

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

            empleados.push({
              empleadoId: record.id,
              idEmpleado: (f[detalleInspeccionFields.ID_EMPLEADO] as string) || "",
              nombreCompleto: (f[detalleInspeccionFields.NOMBRE] as string) || "",
              condiciones,
              observaciones: (f[detalleInspeccionFields.OBSERVACIONES] as string) || "",
            });
          }
        }
      }

      // Crear hoja para esta inspección
      const sheetName = idInspeccion.slice(0, 31).replace(/[*?:\\\/\[\]]/g, "-");
      const ws = wb.addWorksheet(sheetName);
      construirHojaInspeccionEpp(wb, ws, {
        fecha,
        inspector,
        consecutivo: idInspeccion,
        conFirma: false,
        empleados: empleados.map((emp) => ({
          nombre: emp.nombreCompleto,
          condiciones: emp.condiciones,
          observaciones: emp.observaciones,
        })),
      });
    }

    // Generar buffer
    const buffer = await wb.xlsx.writeBuffer();

    const filename = nombreArchivo(
      FORMATO_INSPECCION_EPP,
      "xlsx",
      `CONSOLIDADO_${new Date().toISOString().slice(0, 10)}`
    );

    return new NextResponse(buffer, {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (error) {
    console.error("Error en GET /api/inspecciones-epp/exportar:", error);
    return NextResponse.json(
      { success: false, message: "Error al generar el archivo Excel" },
      { status: 500 }
    );
  }
}
