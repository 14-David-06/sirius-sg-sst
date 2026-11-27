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
import { Y_CONTENIDO, aplicarMembreteYPie, nuevaPagina } from "@/lib/documentos/pdf";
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
  const iv = Buffer.from(ivB64, "base64");
  const decipher = crypto.createDecipheriv("aes-256-cbc", key, iv);
  let dec = decipher.update(encB64, "base64", "utf8");
  dec += decipher.final("utf8");
  return dec;
}

function tryDecryptFirma(encrypted: string): string {
  try {
    const json = JSON.parse(decryptAES(encrypted));
    return (json.signature as string) || "";
  } catch {
    return "";
  }
}

function parseRespuesta(raw: string): string {
  if (!raw) return "—";
  try {
    const p = JSON.parse(raw);
    if (Array.isArray(p)) return p.join(", ");
    return String(p);
  } catch {
    return raw;
  }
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
  } catch {
    /* ignore */
  }
  return kt;
}

function normalizeCorrecta(
  raw: string,
  tipo: string,
  kt: Record<string, string>
): string {
  if (!raw) return "—";
  if (tipo === "Verdadero/Falso")
    return raw.toLowerCase() === "true" ? "Verdadero" : "Falso";
  if (Object.keys(kt).length > 0) {
    if (raw.startsWith("[")) {
      try {
        return (JSON.parse(raw) as string[]).map((k) => kt[k] || k).join(", ");
      } catch {
        return raw;
      }
    }
    return kt[raw] || raw;
  }
  return raw;
}

// ── Batch fetch helper ─────────────────────────────────────
async function batchFetchRecords(
  tableId: string,
  ids: string[],
  fieldIds: string[],
  headers: HeadersInit,
  base: (t: string) => string,
  batchSize = 10
): Promise<AirtableRecord[]> {
  const records: AirtableRecord[] = [];
  const fqs = fieldIds.map((f) => `fields[]=${f}`).join("&");
  for (let i = 0; i < ids.length; i += batchSize) {
    const batch = ids.slice(i, i + batchSize);
    const formula = `OR(${batch.map((id) => `RECORD_ID()='${id}'`).join(",")})`;
    const url = `${base(tableId)}?returnFieldsByFieldId=true&filterByFormula=${encodeURIComponent(formula)}${fqs ? `&${fqs}` : ""}`;
    const res = await fetch(url, { headers, cache: "no-store" });
    if (res.ok) records.push(...((await res.json()).records || []));
  }
  return records;
}

// ══════════════════════════════════════════════════════════
// POST /api/evaluaciones/resultado-pdf-unificado
// Body: { registroRecordId }
// Returns: single PDF with all individual evaluation results
// ══════════════════════════════════════════════════════════
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { registroRecordId, tipo } = body;
    if (!registroRecordId) {
      return NextResponse.json(
        { success: false, message: "registroRecordId requerido" },
        { status: 400 }
      );
    }

    const {
      eventosCapacitacionTableId,
      eventosCapacitacionFields: evtF,
      evalAplicadasTableId,
      evalAplicadasFields: eF,
      plantillasEvalTableId,
      plantillasEvalFields: pF,
      respEvalTableId,
      respEvalFields: rF,
      bancoPreguntasTableId,
      bancoPreguntasFields: bF,
      asistenciaCapacitacionesTableId,
      asistenciaCapacitacionesFields: aF,
    } = airtableSGSSTConfig;

    const headers = getSGSSTHeaders();
    const base = getSGSSTUrl;

    // ── 1. Fetch event ─────────────────────────────────────
    const evtRes = await fetch(
      `${base(eventosCapacitacionTableId)}/${registroRecordId}?returnFieldsByFieldId=true`,
      { headers, cache: "no-store" }
    );
    if (!evtRes.ok) throw new Error("Evento no encontrado");
    const evtFields = (await evtRes.json()).fields || {};

    const progIds = (evtFields[evtF.PROGRAMACION_LINK] as string[]) || [];
    const asisIds = (evtFields[evtF.ASISTENCIA_LINK] as string[]) || [];
    const nombreConferencista =
      (evtFields[evtF.NOMBRE_CONFERENCISTA] as string) || "";
    const eventoFecha = (evtFields[evtF.FECHA] as string) || "";
    const temas = (evtFields[evtF.TEMAS_TRATADOS] as string) || "";
    const eventoNombre =
      temas.split("\n")[0].replace(/^[-•]\s*/, "").trim() ||
      "Evento de Capacitación";

    // Decrypt conferencista signature
    let firmaConferencistaUrl = "";
    const firmaConferencistaCifrada =
      (evtFields[evtF.FIRMA_CONFERENCISTA] as string) || "";
    if (firmaConferencistaCifrada && AES_SECRET) {
      firmaConferencistaUrl = tryDecryptFirma(firmaConferencistaCifrada);
    }

    if (!progIds.length) {
      return NextResponse.json(
        {
          success: false,
          message: "El evento no tiene programaciones asociadas",
        },
        { status: 404 }
      );
    }

    // ── 2. Fetch attendees → employee IDs + firma map ──────
    const employeeIds: string[] = [];
    const firmaMap: Record<string, string> = {}; // empId → firmaDataUrl

    for (let i = 0; i < asisIds.length; i += 50) {
      const batch = asisIds.slice(i, i + 50);
      const formula = `OR(${batch.map((id) => `RECORD_ID()='${id}'`).join(",")})`;
      const url = `${base(asistenciaCapacitacionesTableId)}?returnFieldsByFieldId=true&filterByFormula=${encodeURIComponent(formula)}&fields[]=${aF.ID_EMPLEADO_CORE}&fields[]=${aF.FIRMA}`;
      const res = await fetch(url, { headers, cache: "no-store" });
      if (!res.ok) continue;
      const data = await res.json();
      for (const r of (data.records || []) as AirtableRecord[]) {
        const eid = r.fields[aF.ID_EMPLEADO_CORE] as string;
        if (eid) {
          employeeIds.push(eid);
          const firmaCifrada = (r.fields[aF.FIRMA] as string) || "";
          if (firmaCifrada && AES_SECRET) {
            const url = tryDecryptFirma(firmaCifrada);
            if (url) firmaMap[eid] = url;
          }
        }
      }
    }

    if (!employeeIds.length) {
      return NextResponse.json(
        { success: false, message: "No hay asistentes para este evento" },
        { status: 404 }
      );
    }

    // ── 3. Fetch EvalAplicadas for this event ──────────────
    const progIdsSet = new Set(progIds);
    const evalRecords: AirtableRecord[] = [];
    const evalFieldIds = [
      eF.NOMBRES,
      eF.CEDULA,
      eF.CARGO,
      eF.PLANTILLA,
      eF.FECHA,
      eF.PUNTAJE_OBT,
      eF.PUNTAJE_MAX,
      eF.PORCENTAJE,
      eF.ESTADO,
      eF.INTENTO,
      eF.TIEMPO,
      eF.ID_EMPLEADO,
      eF.PROG_CAP,
      eF.RESP_LINK,
    ];
    const fqs = evalFieldIds.map((f) => `fields[]=${f}`).join("&");

    for (let i = 0; i < employeeIds.length; i += 20) {
      const batch = employeeIds.slice(i, i + 20);
      const formula = encodeURIComponent(
        `OR(${batch.map((id) => `{${eF.ID_EMPLEADO}}="${id}"`).join(",")})`
      );
      let url: string | null = `${base(evalAplicadasTableId)}?returnFieldsByFieldId=true&filterByFormula=${formula}&${fqs}`;
      while (url) {
        const res: Response = await fetch(url, { headers, cache: "no-store" });
        if (!res.ok) break;
        const data = await res.json();
        for (const r of (data.records || []) as AirtableRecord[]) {
          if (
            ((r.fields[eF.PROG_CAP] as string[]) || []).some((pid) =>
              progIdsSet.has(pid)
            )
          ) {
            evalRecords.push(r);
          }
        }
        url = data.offset
          ? `${base(evalAplicadasTableId)}?returnFieldsByFieldId=true&filterByFormula=${formula}&${fqs}&offset=${data.offset}`
          : null;
      }
    }

    if (!evalRecords.length) {
      return NextResponse.json(
        { success: false, message: "No hay evaluaciones para este evento" },
        { status: 404 }
      );
    }

    // ── 4. Best attempt per (cedula, plantilla) ────────────
    const bestMap: Record<string, AirtableRecord> = {};
    for (const r of evalRecords) {
      const cedula = (r.fields[eF.CEDULA] as string) || "";
      const plantillaId =
        ((r.fields[eF.PLANTILLA] as string[]) || [])[0] || "";
      const key = `${cedula}__${plantillaId}`;
      const pct = Number(r.fields[eF.PORCENTAJE]) || 0;
      if (!bestMap[key] || pct > (Number(bestMap[key].fields[eF.PORCENTAJE]) || 0)) {
        bestMap[key] = r;
      }
    }
    const bestEvals = Object.values(bestMap).sort((a, b) =>
      ((a.fields[eF.NOMBRES] as string) || "").localeCompare(
        (b.fields[eF.NOMBRES] as string) || ""
      )
    );

    // ── 5. Fetch plantilla names ───────────────────────────
    const plantillaIds = [
      ...new Set(
        bestEvals
          .flatMap((r) => (r.fields[eF.PLANTILLA] as string[]) || [])
          .filter(Boolean)
      ),
    ];
    const plantillaMap: Record<string, { nombre: string; codigo: string; poblacion: string }> = {};
    if (plantillaIds.length) {
      const formula = `OR(${plantillaIds.map((id) => `RECORD_ID()='${id}'`).join(",")})`;
      const url = `${base(plantillasEvalTableId)}?returnFieldsByFieldId=true&filterByFormula=${encodeURIComponent(formula)}&fields[]=${pF.NOMBRE}&fields[]=${pF.CODIGO}&fields[]=${pF.POBLACION}`;
      const res = await fetch(url, { headers, cache: "no-store" });
      if (res.ok) {
        for (const r of ((await res.json()).records || []) as AirtableRecord[]) {
          plantillaMap[r.id] = {
            nombre: (r.fields[pF.NOMBRE] as string) || "Evaluación",
            codigo: ((r.fields[pF.CODIGO] as string) || "EVAL").replace(
              /[^A-Za-z0-9-]/g,
              ""
            ),
            poblacion: (r.fields[pF.POBLACION] as string) || "",
          };
        }
      }
    }

    // ── Filter evaluations by tipo (population) ───────────
    const filteredEvals = tipo
      ? bestEvals.filter((r) => {
          const plId = ((r.fields[eF.PLANTILLA] as string[]) || [])[0] || "";
          const pob = (plantillaMap[plId]?.poblacion || "").trim().toUpperCase();
          const tipoUpper = String(tipo).toUpperCase();
          // Backwards compat: "regular" = not COPASST
          if (tipoUpper === "REGULAR") return !pob.includes("COPASST");
          // Backwards compat: "copasst"
          if (tipoUpper === "COPASST") return pob.includes("COPASST");
          // "General" matches empty/General population
          if (tipoUpper === "GENERAL") return !pob || pob === "GENERAL";
          // Any other population: exact includes match
          return pob.includes(tipoUpper);
        })
      : bestEvals;

    if (!filteredEvals.length) {
      return NextResponse.json(
        {
          success: false,
          message: tipo
            ? `No hay evaluaciones de tipo "${tipo}" para este evento`
            : "No hay evaluaciones para este evento",
        },
        { status: 404 }
      );
    }

    // ── 6. Batch fetch ALL RespEval + BancoPreguntas ───────
    const allRespIds = filteredEvals.flatMap(
      (r) => (r.fields[eF.RESP_LINK] as string[]) || []
    );
    const respRecords = await batchFetchRecords(
      respEvalTableId,
      allRespIds,
      [],
      headers,
      base
    );
    const respById: Record<string, AirtableRecord> = {};
    for (const r of respRecords) respById[r.id] = r;

    const allPregIds = [
      ...new Set(
        respRecords
          .flatMap((r) => (r.fields[rF.PREGUNTA] as string[]) || [])
          .filter(Boolean)
      ),
    ];
    const pregRecords = await batchFetchRecords(
      bancoPreguntasTableId,
      allPregIds,
      [],
      headers,
      base
    );
    const pregMap: Record<string, Record<string, unknown>> = {};
    for (const r of pregRecords) pregMap[r.id] = r.fields;

    // ── 7. Lookup cargos from Personal table ──────────────
    const allCedulas = [
      ...new Set(
        filteredEvals
          .map((r) => (r.fields[eF.CEDULA] as string) || "")
          .filter(Boolean)
      ),
    ];
    const cargoLookup: Record<string, string> = {};
    if (allCedulas.length) {
      try {
        const { personalTableId, personalFields: pFields } = airtableConfig;
        const rolLookupId = pFields.ROL_LOOKUP;
        for (let i = 0; i < allCedulas.length; i += 10) {
          const batch = allCedulas.slice(i, i + 10);
          const formula = `OR(${batch.map((c) => `{${pFields.NUMERO_DOCUMENTO}}='${c.replace(/'/g, "\\'")}'`).join(",")})`;
          const pUrl = `${getAirtableUrl(personalTableId)}?returnFieldsByFieldId=true&filterByFormula=${encodeURIComponent(formula)}&fields[]=${rolLookupId}&fields[]=${pFields.NUMERO_DOCUMENTO}`;
          const pRes = await fetch(pUrl, {
            headers: getAirtableHeaders(),
            cache: "no-store",
          });
          if (pRes.ok) {
            for (const r of ((await pRes.json()).records || []) as AirtableRecord[]) {
              const doc = (r.fields[pFields.NUMERO_DOCUMENTO] as string) || "";
              const rawRol = r.fields[rolLookupId];
              const cargo = Array.isArray(rawRol) ? (rawRol[0] as string) || "" : (rawRol as string) || "";
              if (doc && cargo) cargoLookup[doc] = cargo;
            }
          }
        }
      } catch {
        /* skip */
      }
    }

    // ── 8. Generate unified PDF (PRC-SST-001 v02) ──────────
    const doc = new jsPDF({
      orientation: "portrait",
      unit: "mm",
      format: "letter",
      compress: true,
    });

    // ── Render each evaluation as its own section ──────────
    for (let evalIdx = 0; evalIdx < filteredEvals.length; evalIdx++) {
      const ef = filteredEvals[evalIdx].fields;

      const y = evalIdx > 0 ? nuevaPagina(doc) : Y_CONTENIDO;

      const nombres = (ef[eF.NOMBRES] as string) || "";
      const cedula = (ef[eF.CEDULA] as string) || "";
      let cargo = cargoLookup[cedula] || (ef[eF.CARGO] as string) || "—";
      if (!cargo) cargo = "—";
      const fecha = (ef[eF.FECHA] as string) || "";
      const puntajeObt = Number(ef[eF.PUNTAJE_OBT]) || 0;
      const puntajeMax = Number(ef[eF.PUNTAJE_MAX]) || 0;
      const porcentaje = Number(ef[eF.PORCENTAJE]) || 0;
      const estado = (ef[eF.ESTADO] as string) || "";
      const intento = Number(ef[eF.INTENTO]) || 1;
      const tiempo = Number(ef[eF.TIEMPO]) || 0;
      const plantillaId =
        ((ef[eF.PLANTILLA] as string[]) || [])[0] || "";
      const pl = plantillaMap[plantillaId] || {
        nombre: "Evaluación",
        codigo: "EVAL",
      };
      const respLinkIds = (ef[eF.RESP_LINK] as string[]) || [];
      const empleadoCoreId = (ef[eF.ID_EMPLEADO] as string) || "";

      // Employee signature
      const firmaEmpleadoUrl = firmaMap[empleadoCoreId] || "";

      // Build question list for this evaluation
      const evalResps = respLinkIds
        .map((id) => respById[id])
        .filter(Boolean)
        .sort(
          (a, b) =>
            (Number(a.fields[rF.ORDEN]) || 0) -
            (Number(b.fields[rF.ORDEN]) || 0)
        );

      const preguntas = evalResps.map((r) => {
        const pregId =
          ((r.fields[rF.PREGUNTA] as string[]) || [])[0] || "";
        const pf = pregMap[pregId] || {};
        const tipo = (pf[bF.TIPO] as string) || "";
        const kt = buildKeyToText((pf[bF.OPCIONES_JSON] as string) || "");
        return {
          texto: (pf[bF.TEXTO] as string) || "—",
          tipo,
          respuestaDada: parseRespuesta(
            (r.fields[rF.RESPUESTA_DADA] as string) || ""
          ),
          respuestaCorrecta: normalizeCorrecta(
            (pf[bF.RESPUESTA_CORRECTA] as string) || "",
            tipo,
            kt
          ),
          esCorrecta: !!r.fields[rF.ES_CORRECTA],
          puntaje: Number(r.fields[rF.PUNTAJE]) || 0,
          explicacion: (pf[bF.EXPLICACION] as string) || "",
        };
      });

      dibujarResultadoEvaluacion(
        doc,
        {
          nombres,
          cedula,
          cargo,
          fecha,
          plantillaNombre: pl.nombre,
          evento: eventoNombre,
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
        y
      );
    }

    aplicarMembreteYPie(doc, FORMATO);

    // ── Return PDF ─────────────────────────────────────────
    const pdfBuffer = Buffer.from(doc.output("arraybuffer"));

    // `tipo` llega como la población de la plantilla ("COPASST", "Todos los
    // Colaboradores"). Un evento con varias poblaciones genera un PDF por cada
    // una: sin el sufijo todas se llamarían igual y el navegador guardaría las
    // siguientes como "(1)", "(2)".
    const tipoSlug = tipo
      ? String(tipo)
          .normalize("NFD")                              // separa las tildes
          .split("")
          .filter((ch) => /[a-zA-Z0-9 ]/.test(ch))       // descarta acentos y signos
          .join("")
          .trim()
          .replace(/\s+/g, "-")
      : "";
    const filename = nombreArchivo(
      FORMATO,
      "pdf",
      [tipoSlug, eventoFecha || "sin-fecha"].filter(Boolean).join("_")
    );

    return new NextResponse(pdfBuffer, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (err) {
    console.error("[resultado-pdf-unificado] Error:", err);
    return NextResponse.json(
      {
        success: false,
        message:
          err instanceof Error ? err.message : "Error al generar PDF unificado",
      },
      { status: 500 }
    );
  }
}
