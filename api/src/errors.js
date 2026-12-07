export function apiError(error, _req, res, _next) {
  const status = [400, 404, 409, 413, 429].includes(error.status)
    ? error.status
    : 503;
  if (status === 503) console.error("[api]", error.message);
  const message =
    status === 413
      ? "El cuerpo de la solicitud supera el tamaño permitido."
      : error.type === "entity.parse.failed"
        ? "El cuerpo de la solicitud debe ser JSON válido."
        : status < 500
          ? error.message
          : "El servicio no está disponible temporalmente.";
  res.status(status).json({ error: message });
}
