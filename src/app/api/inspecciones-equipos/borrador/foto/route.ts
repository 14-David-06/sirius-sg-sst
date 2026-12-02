import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/authMiddleware";
import { getPresignedUploadUrl, deleteFromS3 } from "@/infrastructure/config/awsS3";
import {
  usuarioBorrador,
  prefijoFotosBorrador,
  esFotoDelUsuario,
} from "@/lib/inspecciones-equipos/borrador";

// ══════════════════════════════════════════════════════════
// /api/inspecciones-equipos/borrador/foto
// Fotos del borrador de inspección de equipos, subidas a S3 apenas se toman.
//
// POST   { equipoId, type }  → { key, uploadUrl } (PUT directo a S3, 10 min)
// DELETE { key }             → borra una foto reemplazada o quitada
// ══════════════════════════════════════════════════════════

const RECORD_ID = /^rec[a-zA-Z0-9]{14}$/;

const EXTENSIONES: Record<string, string> = {
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/gif": "gif",
};

async function usuarioDeLaSesion(req: NextRequest) {
  const auth = await requireAuth(req);
  if (!auth.authenticated) return { error: auth.response! };
  const usuario = usuarioBorrador(auth.user!);
  if (!usuario) {
    return {
      error: NextResponse.json(
        { success: false, message: "La sesión no identifica al usuario" },
        { status: 400 }
      ),
    };
  }
  return { usuario };
}

export async function POST(req: NextRequest) {
  const sesion = await usuarioDeLaSesion(req);
  if ("error" in sesion) return sesion.error;

  try {
    const { equipoId, type } = (await req.json()) as { equipoId?: string; type?: string };

    if (!equipoId || !RECORD_ID.test(equipoId)) {
      return NextResponse.json(
        { success: false, message: "ID de equipo inválido" },
        { status: 400 }
      );
    }
    if (!type || !/^image\/[a-z0-9.+-]+$/i.test(type)) {
      return NextResponse.json(
        { success: false, message: "Formato no permitido. Use una imagen válida" },
        { status: 400 }
      );
    }

    const ext = EXTENSIONES[type.toLowerCase()] ?? "jpg";
    const key = `${prefijoFotosBorrador(sesion.usuario)}${equipoId}-${Date.now()}.${ext}`;
    const uploadUrl = await getPresignedUploadUrl(key, type, 600);

    return NextResponse.json({ success: true, key, uploadUrl });
  } catch (error) {
    console.error("Error en POST /api/inspecciones-equipos/borrador/foto:", error);
    return NextResponse.json(
      { success: false, message: "Error al preparar la subida de la foto" },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  const sesion = await usuarioDeLaSesion(req);
  if ("error" in sesion) return sesion.error;

  try {
    const { key } = (await req.json()) as { key?: string };
    if (!esFotoDelUsuario(key, sesion.usuario)) {
      return NextResponse.json(
        { success: false, message: "Key de S3 inválida" },
        { status: 400 }
      );
    }
    await deleteFromS3(key);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Error en DELETE /api/inspecciones-equipos/borrador/foto:", error);
    return NextResponse.json(
      { success: false, message: "No se pudo borrar la foto" },
      { status: 500 }
    );
  }
}
