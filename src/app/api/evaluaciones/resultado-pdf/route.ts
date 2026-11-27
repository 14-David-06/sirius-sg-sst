import { NextRequest, NextResponse } from "next/server";
import { jsPDF } from "jspdf";
import crypto from "crypto";
import {
  airtableSGSSTConfig,
  getSGSSTUrl,
  getSGSSTHeaders,
} from "@/infrastructure/config/airtableSGSST";
import {
  airtableConfig,
  getAirtableUrl,
  getAirtableHeaders,
} from "@/infrastructure/config/airtable";
import { FORMATOS, nombreArchivo } from "@/lib/documentos/listadoMaestro";
import { Y_CONTENIDO, aplicarMembreteYPie } from "@/lib/documentos/pdf";
import { dibujarResultadoEvaluacion } from "@/lib/evaluaciones/resultadoPdf";

const FORMATO = FORMATOS.RESULTADO_EVALUACION;

interface AirtableRecord {
  id: string;
  fields: Record<string, unknown>;
}

// ── Helpers ────────────────────────────────────────────────
const AES_SECRET = process.env.AES_SIGNATURE_SECRET || "";

function decryptAES(encryptedStr: string): string {
  const [ivB64, encB64] = encryptedStr.split(":");
  if (!ivB64 || !encB64) throw new Error("Formato de cifrado inválido");
  const key = crypto.createHash("sha256").update(AES_SECRET).digest();
  const iv  = Buffer.from(ivB64, "base64");
  const decipher = crypto.createDecipheriv("aes-256-cbc", key, iv);
  let dec = decipher.update(encB64, "base64", "utf8");
  dec += decipher.final("utf8");
  return dec;
}

function tryDecryptFirma(encrypted: string): string {
  try {
    const json = JSON.parse(decryptAES(encrypted));
    return (json.signature as string) || "";
  } catch { return ""; }
}

function parseRespuesta(raw: string): string {
  if (!raw) return "—";
  try {
    const p = JSON.parse(raw);
    if (Array.isArray(p)) return p.join(", ");
    return String(p);
  } catch { return raw; }
}

function buildKeyToText(opcionesRaw: string): Record<string, string> {
  const kt: Record<string, string> = {};
  if (!opcionesRaw) return kt;
  try {
    const parsed = JSON.parse(opcionesRaw);
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (item && typeof item === "object" && item.key && item.texto) {
          kt[item.key as string] = item.texto as string;
        }
      }
    }
  } catch { /* ignore */ }
  return kt;
}

function normalizeCorrecta(raw: string, tipo: string, kt: Record<string, string>): string {
  if (!raw) return "—";
  if (tipo === "Verdadero/Falso") return raw.toLowerCase() === "true" ? "Verdadero" : "Falso";
  if (Object.keys(kt).length > 0) {
    if (raw.startsWith("[")) {
      try { return (JSON.parse(raw) as string[]).map(k => kt[k] || k).join(", "); }
      catch { return raw; }
    }
    return kt[raw] || raw;
  }
  return raw;
}

// ══════════════════════════════════════════════════════════
// POST /api/evaluaciones/resultado-pdf
// Body: { evalAplicadaId, registroRecordId?, empleadoCoreId? }
// Returns: individual PDF with all questions + answers + signatures
// ══════════════════════════════════════════════════════════
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { evalAplicadaId, registroRecordId, empleadoCoreId } = body;
    if (!evalAplicadaId) {
      return NextResponse.json({ success: false, message: "evalAplicadaId requerido" }, { status: 400 });
    }

    const {
      evalAplicadasTableId,
      evalAplicadasFields: eF,
      plantillasEvalTableId,
      plantillasEvalFields: pF,
      respEvalTableId,
      respEvalFields: rF,
      bancoPreguntasTableId,
      bancoPreguntasFields: bF,
      eventosCapacitacionTableId,
      eventosCapacitacionFields: evtF,
      asistenciaCapacitacionesTableId,
      asistenciaCapacitacionesFields: aF,
    } = airtableSGSSTConfig;

    const headers = getSGSSTHeaders();
    const base = getSGSSTUrl;

    // ── 1. Fetch EvalAplicadas ─────────────────────────────
    const evalRes = await fetch(`${base(evalAplicadasTableId)}/${evalAplicadaId}?returnFieldsByFieldId=true`, { headers, cache: "no-store" });
    if (!evalRes.ok) throw new Error("Evaluación no encontrada");
    const ef = (await evalRes.json()).fields || {};

    const nombres    = ef[eF.NOMBRES]    as string || "";
    const cedula     = ef[eF.CEDULA]     as string || "";
    let   cargo      = "";
    const cargoFromEval = ef[eF.CARGO] as string || "";
    const fecha      = ef[eF.FECHA]      as string || "";
    const puntajeObt = Number(ef[eF.PUNTAJE_OBT]) || 0;
    const puntajeMax = Number(ef[eF.PUNTAJE_MAX]) || 0;
    const porcentaje = Number(ef[eF.PORCENTAJE])  || 0;
    const estado     = ef[eF.ESTADO]     as string || "";
    const intento    = Number(ef[eF.INTENTO])     || 1;
    const tiempo     = Number(ef[eF.TIEMPO])      || 0;
    const plantillaId = ((ef[eF.PLANTILLA] as string[]) || [])[0] || "";
    const respLinkIds = (ef[eF.RESP_LINK] as string[]) || [];

    // Always look up cargo from the Personal table (CARGO field preferred)
    if (cedula) {
      try {
        const { personalTableId, personalFields: pFields } = airtableConfig;
        const rolLookupId = pFields.ROL_LOOKUP;
        const formula = `{${pFields.NUMERO_DOCUMENTO}}='${cedula.replace(/'/g, "\\'")}'`;
        const pUrl = `${getAirtableUrl(personalTableId)}?returnFieldsByFieldId=true&filterByFormula=${encodeURIComponent(formula)}&fields[]=${rolLookupId}&maxRecords=1`;
        const pRes = await fetch(pUrl, { headers: getAirtableHeaders(), cache: "no-store" });
        if (pRes.ok) {
          const pData = await pRes.json();
          const rec = (pData.records || [])[0];
          if (rec) {
            const rawRol = rec.fields[rolLookupId];
            cargo = Array.isArray(rawRol) ? (rawRol[0] as string) || "" : (rawRol as string) || "";
          }
        }
      } catch { /* skip fallback on error */ }
    }
    if (!cargo) cargo = cargoFromEval || "—";

    // ── 2. Fetch plantilla info ────────────────────────────
    let plantillaNombre = "Evaluación";
    let plantillaCodigo = "EVAL";
    if (plantillaId) {
      const plRes = await fetch(`${base(plantillasEvalTableId)}/${plantillaId}?returnFieldsByFieldId=true&fields[]=${pF.NOMBRE}&fields[]=${pF.CODIGO}`, { headers, cache: "no-store" });
      if (plRes.ok) {
        const plF = (await plRes.json()).fields || {};
        plantillaNombre = plF[pF.NOMBRE] as string || "Evaluación";
        plantillaCodigo = (plF[pF.CODIGO] as string || "EVAL").replace(/[^A-Za-z0-9-]/g, "");
      }
    }

    // ── 3. Fetch event + signatures ────────────────────────
    let nombreConferencista = "";
    let firmaConferencistaUrl = "";    // raw data URL after decrypt
    let firmaEmpleadoUrl = "";         // raw data URL after decrypt
    let asisIds: string[] = [];

    if (registroRecordId) {
      const evtRes = await fetch(`${base(eventosCapacitacionTableId)}/${registroRecordId}?returnFieldsByFieldId=true`, { headers, cache: "no-store" });
      if (evtRes.ok) {
        const evtFields = (await evtRes.json()).fields || {};
        nombreConferencista = evtFields[evtF.NOMBRE_CONFERENCISTA] as string || "";
        asisIds = (evtFields[evtF.ASISTENCIA_LINK] as string[]) || [];

        // Decrypt conferencista signature
        const firmaConferencistaCifrada = evtFields[evtF.FIRMA_CONFERENCISTA] as string || "";
        if (firmaConferencistaCifrada && AES_SECRET) {
          firmaConferencistaUrl = tryDecryptFirma(firmaConferencistaCifrada);
        }
      }
    }

    // Find employee asistencia record and get their firma
    if (asisIds.length > 0 && (empleadoCoreId || cedula)) {
      const batchSize = 50;
      outerLoop: for (let i = 0; i < asisIds.length; i += batchSize) {
        const batch = asisIds.slice(i, i + batchSize);
        const formula = `OR(${batch.map(id => `RECORD_ID()='${id}'`).join(",")})`;
        const url = `${base(asistenciaCapacitacionesTableId)}?returnFieldsByFieldId=true&filterByFormula=${encodeURIComponent(formula)}&fields[]=${aF.ID_EMPLEADO_CORE}&fields[]=${aF.FIRMA}`;
        const res = await fetch(url, { headers, cache: "no-store" });
        if (!res.ok) continue;
        const data = await res.json();
        for (const r of (data.records || []) as AirtableRecord[]) {
          const eid = r.fields[aF.ID_EMPLEADO_CORE] as string || "";
          if (empleadoCoreId ? eid === empleadoCoreId : eid === cedula) {
            const firmaCifrada = r.fields[aF.FIRMA] as string || "";
            if (firmaCifrada && AES_SECRET) {
              firmaEmpleadoUrl = tryDecryptFirma(firmaCifrada);
            }
            break outerLoop;
          }
        }
      }
    }

    // ── 4. Fetch RespEval records ──────────────────────────
    const respRecords: AirtableRecord[] = [];
    if (respLinkIds.length > 0) {
      for (let i = 0; i < respLinkIds.length; i += 10) {
        const batch = respLinkIds.slice(i, i + 10);
        const formula = `OR(${batch.map(id => `RECORD_ID()='${id}'`).join(",")})`;
        const res = await fetch(`${base(respEvalTableId)}?returnFieldsByFieldId=true&filterByFormula=${encodeURIComponent(formula)}`, { headers, cache: "no-store" });
        if (res.ok) respRecords.push(...((await res.json()).records || []));
      }
    }

    respRecords.sort((a, b) => (Number(a.fields[rF.ORDEN]) || 0) - (Number(b.fields[rF.ORDEN]) || 0));

    // ── 5. Batch-fetch BancoPreguntas ──────────────────────
    const pregIds = respRecords.flatMap(r => (r.fields[rF.PREGUNTA] as string[]) || []).filter(Boolean);
    const pregMap: Record<string, Record<string, unknown>> = {};
    for (let i = 0; i < pregIds.length; i += 10) {
      const batch = pregIds.slice(i, i + 10);
      const formula = `OR(${batch.map(id => `RECORD_ID()='${id}'`).join(",")})`;
      const res = await fetch(`${base(bancoPreguntasTableId)}?returnFieldsByFieldId=true&filterByFormula=${encodeURIComponent(formula)}`, { headers, cache: "no-store" });
      if (res.ok) {
        for (const r of ((await res.json()).records || []) as AirtableRecord[]) {
          pregMap[r.id] = r.fields;
        }
      }
    }

    // ── 6. Build question list ─────────────────────────────
    const preguntas = respRecords.map(r => {
      const pregId = ((r.fields[rF.PREGUNTA] as string[]) || [])[0] || "";
      const pf     = pregMap[pregId] || {};
      const tipo   = pf[bF.TIPO] as string || "";
      const kt     = buildKeyToText(pf[bF.OPCIONES_JSON] as string || "");
      return {
        texto:             pf[bF.TEXTO]             as string || "—",
        tipo,
        respuestaDada:     parseRespuesta(r.fields[rF.RESPUESTA_DADA] as string || ""),
        respuestaCorrecta: normalizeCorrecta(pf[bF.RESPUESTA_CORRECTA] as string || "", tipo, kt),
        esCorrecta:        !!(r.fields[rF.ES_CORRECTA]),
        puntaje:           Number(r.fields[rF.PUNTAJE]) || 0,
        explicacion:       pf[bF.EXPLICACION] as string || "",
      };
    });

    // ── 7. Generate PDF (PRC-SST-001 v02) ──────────────────
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "letter", compress: true });

    dibujarResultadoEvaluacion(
      doc,
      {
        nombres,
        cedula,
        cargo,
        fecha,
        plantillaNombre,
        intento,
        tiempo,
        puntajeObt,
        puntajeMax,
        porcentaje,
        estado,
        preguntas,
        firmaEmpleado: firmaEmpleadoUrl,
        nombreConferencista,
        firmaConferencista: firmaConferencistaUrl,
      },
      Y_CONTENIDO
    );

    aplicarMembreteYPie(doc, FORMATO);

    // ── Return PDF ─────────────────────────────────────────
    const pdfBuffer = Buffer.from(doc.output("arraybuffer"));
    const filename = nombreArchivo(
      FORMATO,
      "pdf",
      `${cedula || "eval"}_${plantillaCodigo.replace(/-/g, "")}_${fecha || "sin-fecha"}`
    );

    return new NextResponse(pdfBuffer, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (err) {
    console.error("[resultado-pdf] Error:", err);
    return NextResponse.json(
      { success: false, message: err instanceof Error ? err.message : "Error al generar PDF" },
      { status: 500 }
    );
  }
}
