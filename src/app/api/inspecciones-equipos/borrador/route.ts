import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/authMiddleware";
import { getSignedUrlForKey } from "@/infrastructure/config/awsS3";
import {
  TAMANO_MAXIMO_BORRADOR,
  usuarioBorrador,
  esFotoDelUsuario,
  leerBorrador,
  guardarBorrador,
  eliminarBorrador,
  type BorradorServidor,
  type FotoBorrador,
} from "@/lib/inspecciones-equipos/borrador";

// ══════════════════════════════════════════════════════════
// /api/inspecciones-equipos/borrador
// Borrador del formulario de inspección de equipos, uno por usuario.
//
// GET    → { success, data: borrador | null, fotosUrl: { equipoId: url } }
// PUT    → guarda el borrador (body: el JSON completo)
// DELETE → lo descarta. ?fotos=conservar deja las fotos (ya son evidencia)
// ══════════════════════════════════════════════════════════

const URL_FOTO_SEGUNDOS = 12 * 60 * 60;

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

export async function GET(req: NextRequest) {
  const sesion = await usuarioDeLaSesion(req);
  if ("error" in sesion) return sesion.error;

  try {
    const data = await leerBorrador(sesion.usuario);
    const fotosUrl: Record<string, string> = {};
    if (data?.fotos) {
      await Promise.all(
        Object.entries(data.fotos).map(async ([equipoId, foto]) => {
          if (!esFotoDelUsuario(foto?.key, sesion.usuario)) return;
          fotosUrl[equipoId] = await getSignedUrlForKey(foto.key, URL_FOTO_SEGUNDOS);
        })
      );
    }
    return NextResponse.json({ success: true, data, fotosUrl });
  } catch (error) {
    console.error("Error en GET /api/inspecciones-equipos/borrador:", error);
    return NextResponse.json(
      { success: false, message: "No se pudo leer el borrador" },
      { status: 500 }
    );
  }
}

export async function PUT(req: NextRequest) {
  const sesion = await usuarioDeLaSesion(req);
  if ("error" in sesion) return sesion.error;

  try {
    const texto = await req.text();
    if (texto.length > TAMANO_MAXIMO_BORRADOR) {
      return NextResponse.json(
        { success: false, message: "El borrador supera el tamaño permitido" },
        { status: 413 }
      );
    }

    let borrador: BorradorServidor;
    try {
      borrador = JSON.parse(texto);
    } catch {
      return NextResponse.json(
        { success: false, message: "El borrador no es un JSON válido" },
        { status: 400 }
      );
    }

    if (
      !borrador ||
      typeof borrador !== "object" ||
      Array.isArray(borrador) ||
      typeof borrador.version !== "number" ||
      typeof borrador.inspeccionesData !== "object"
    ) {
      return NextResponse.json(
        { success: false, message: "Formato de borrador inválido" },
        { status: 400 }
      );
    }

    // Solo se aceptan fotos de la carpeta del propio usuario: el GET firma
    // URLs de lectura para ellas
    const fotos: Record<string, FotoBorrador> = {};
    for (const [equipoId, foto] of Object.entries(borrador.fotos ?? {})) {
      if (esFotoDelUsuario(foto?.key, sesion.usuario)) {
        fotos[equipoId] = {
          key: foto.key,
          name: String(foto.name ?? "foto"),
          type: String(foto.type ?? "image/jpeg"),
        };
      }
    }
    // El base64 de los borradores viejos de localStorage no se sube nunca
    delete borrador.fotosBase64;

    await guardarBorrador(sesion.usuario, {
      ...borrador,
      fotos,
      actualizadoEnServidor: new Date().toISOString(),
    });

    return NextResponse.json({ success: true, savedAt: borrador.savedAt });
  } catch (error) {
    console.error("Error en PUT /api/inspecciones-equipos/borrador:", error);
    return NextResponse.json(
      { success: false, message: "No se pudo guardar el borrador" },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  const sesion = await usuarioDeLaSesion(req);
  if ("error" in sesion) return sesion.error;

  try {
    const conservarFotos = req.nextUrl.searchParams.get("fotos") === "conservar";
    await eliminarBorrador(sesion.usuario, conservarFotos);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Error en DELETE /api/inspecciones-equipos/borrador:", error);
    return NextResponse.json(
      { success: false, message: "No se pudo eliminar el borrador" },
      { status: 500 }
    );
  }
}
