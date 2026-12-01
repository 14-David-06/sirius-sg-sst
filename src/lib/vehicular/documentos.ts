/**
 * Lectura de SOAT y Tecnomecánica por vehículo.
 *
 * No se filtra con `filterByFormula`: dentro de una fórmula el campo de enlace
 * `Vehiculo` vale el campo primario del vehículo (p. ej. "SIRIUS-PER-0003"), no
 * su record ID, así que `FIND(recordId, {Vehiculo})` nunca coincide y el
 * vehículo aparecía siempre "Sin registro". Por eso se trae la tabla (es
 * pequeña) y se cruza por el ID del enlace aquí, como ya hace el listado.
 */
import { airtableSGSSTConfig, getSGSSTUrl, getSGSSTHeaders } from "@/infrastructure/config/airtableSGSST";

export type TipoDocumentoVehicular = "SOAT" | "Tecnomecánica";

export interface DocumentoVehicularRecord {
  id: string;
  fields: Record<string, unknown>;
}

// La opción "Tecnomecánica" quedó grabada en Airtable con U+FFFD en lugar de la
// "á" ("Tecnomec�nica"). Se compara por esqueleto para que funcione antes y
// después de que alguien corrija el nombre en la base.
const esqueleto = (valor: unknown) =>
  String(valor ?? "")
    .trim()
    .toLowerCase()
    .normalize("NFC")
    .replace(/[áéíóúñü�]/g, "?");

export const esTipoDocumento = (valor: unknown, tipo: TipoDocumentoVehicular) =>
  esqueleto(valor) === esqueleto(tipo);

/** Documentos enlazados a cada uno de los vehículos pedidos, agrupados por vehículo. */
export async function obtenerDocumentosPorVehiculo(
  vehiculoIds: string[],
): Promise<Map<string, DocumentoVehicularRecord[]>> {
  const F = airtableSGSSTConfig.documentosVehicularesFields;
  const url = getSGSSTUrl(airtableSGSSTConfig.documentosVehicularesTableId);
  const headers = getSGSSTHeaders();
  const buscados = new Set(vehiculoIds);
  const porVehiculo = new Map<string, DocumentoVehicularRecord[]>();

  let offset: string | undefined;
  do {
    const params = new URLSearchParams({ returnFieldsByFieldId: "true", pageSize: "100" });
    if (offset) params.set("offset", offset);

    const response = await fetch(`${url}?${params}`, { headers });
    // Si la consulta falla se corta aquí: devolver "sin documentos" haría que
    // la UI creara duplicados en lugar de actualizar los existentes.
    if (!response.ok) {
      throw new Error(`Airtable respondió ${response.status} al consultar documentos vehiculares`);
    }

    const data = await response.json();
    for (const record of (data.records ?? []) as DocumentoVehicularRecord[]) {
      const enlaces = record.fields[F.VEHICULO_LINK];
      if (!Array.isArray(enlaces)) continue;
      for (const vehiculoId of enlaces) {
        if (!buscados.has(vehiculoId)) continue;
        const lista = porVehiculo.get(vehiculoId) ?? [];
        lista.push(record);
        porVehiculo.set(vehiculoId, lista);
      }
    }
    offset = data.offset;
  } while (offset);

  return porVehiculo;
}

/** Documento del tipo pedido; si hay duplicados, el de vencimiento más lejano. */
export function documentoDelTipo(
  documentos: DocumentoVehicularRecord[],
  tipo: TipoDocumentoVehicular,
): DocumentoVehicularRecord | null {
  const F = airtableSGSSTConfig.documentosVehicularesFields;
  const delTipo = documentos.filter((d) => esTipoDocumento(d.fields[F.TIPO_DOCUMENTO], tipo));
  if (delTipo.length === 0) return null;

  const vencimiento = (d: DocumentoVehicularRecord) => String(d.fields[F.FECHA_VENCIMIENTO] ?? "");
  return delTipo.reduce((mejor, d) => (vencimiento(d) > vencimiento(mejor) ? d : mejor));
}
