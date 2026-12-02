// ══════════════════════════════════════════════════════════
// Borrador de la inspección de equipos de emergencia en S3
//
// El formulario de /dashboard/inspecciones-equipos se guarda en el servidor
// mientras se diligencia, para que sobreviva a un cambio de equipo o a que se
// borren los datos de navegación. Hay un borrador por usuario:
//
//   borradores/inspecciones-equipos/<usuario>.json        el formulario
//   inspeccion-equipos-evidencias/borradores/<usuario>/…  sus fotos
//
// Las fotos se suben a la carpeta de evidencias desde el principio: al
// finalizar, la misma key se enlaza al detalle en Airtable sin volver a subir
// nada. Por eso al cerrar el borrador tras un guardado exitoso las fotos se
// conservan, y solo se borran cuando el usuario descarta el borrador.
// ══════════════════════════════════════════════════════════

import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import {
  getS3Client,
  s3Config,
  S3_FOLDERS,
  deleteFromS3,
} from "@/infrastructure/config/awsS3";
import type { JwtPayload } from "@/lib/jwt";

/** Tope del JSON del borrador. Las firmas viajan como PNG en base64. */
export const TAMANO_MAXIMO_BORRADOR = 3 * 1024 * 1024;

export interface FotoBorrador {
  key: string;
  name: string;
  type: string;
}

/** Lo que el servidor necesita entender del borrador; el resto lo guarda tal cual. */
export interface BorradorServidor {
  version: number;
  savedAt: string;
  fotos?: Record<string, FotoBorrador>;
  [campo: string]: unknown;
}

/**
 * Identificador del usuario dentro de las keys de S3. Sale del JWT, nunca del
 * cliente: así nadie puede leer ni pisar el borrador de otra persona.
 */
export function usuarioBorrador(user: JwtPayload): string | null {
  const id = (user.idEmpleado || user.numeroDocumento || "").trim();
  if (!id) return null;
  return id.replace(/[^A-Za-z0-9_-]/g, "_");
}

function keyBorrador(usuario: string): string {
  return `${S3_FOLDERS.BORRADORES}/inspecciones-equipos/${usuario}.json`;
}

/** Carpeta de las fotos del borrador de un usuario (termina en `/`). */
export function prefijoFotosBorrador(usuario: string): string {
  return `${S3_FOLDERS.INSPECCION_EQUIPOS}/borradores/${usuario}/`;
}

export function esFotoDelUsuario(key: unknown, usuario: string): key is string {
  return (
    typeof key === "string" &&
    key.startsWith(prefijoFotosBorrador(usuario)) &&
    !key.includes("..")
  );
}

function noExiste(error: unknown): boolean {
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e?.name === "NoSuchKey" || e?.$metadata?.httpStatusCode === 404;
}

export async function leerBorrador(usuario: string): Promise<BorradorServidor | null> {
  try {
    const res = await getS3Client().send(
      new GetObjectCommand({ Bucket: s3Config.bucketName, Key: keyBorrador(usuario) })
    );
    if (!res.Body) return null;
    return JSON.parse(await res.Body.transformToString()) as BorradorServidor;
  } catch (error) {
    if (noExiste(error)) return null;
    throw error;
  }
}

export async function guardarBorrador(
  usuario: string,
  borrador: BorradorServidor
): Promise<void> {
  await getS3Client().send(
    new PutObjectCommand({
      Bucket: s3Config.bucketName,
      Key: keyBorrador(usuario),
      Body: JSON.stringify(borrador),
      ContentType: "application/json",
    })
  );
}

/**
 * Borra el borrador. Con `conservarFotos` (tras un guardado exitoso) las fotos
 * quedan en S3 porque ya son la evidencia enlazada en Airtable.
 */
export async function eliminarBorrador(
  usuario: string,
  conservarFotos: boolean
): Promise<void> {
  if (!conservarFotos) {
    const borrador = await leerBorrador(usuario).catch(() => null);
    const keys = Object.values(borrador?.fotos ?? {})
      .map((f) => f?.key)
      .filter((k): k is string => esFotoDelUsuario(k, usuario));
    await Promise.all(
      keys.map((k) =>
        deleteFromS3(k).catch((err) =>
          console.error("[borrador-inspeccion-equipos] No se pudo borrar la foto", k, err)
        )
      )
    );
  }
  await deleteFromS3(keyBorrador(usuario));
}
