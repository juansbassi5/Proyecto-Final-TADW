import { Router } from "express";

export function recommendationsRouter() {
  const router = Router();
  const base = process.env.RECOMMENDER_URL || "http://recommender:8000";

  async function proxy(req, res, path, isStatus = false) {
    res.set("Cache-Control", "no-store");
    const allowed = isStatus ? [] : ["limit"];
    if (
      Object.keys(req.query).some((key) => !allowed.includes(key)) ||
      (req.query.limit !== undefined &&
        (typeof req.query.limit !== "string" ||
          !/^[1-9]\d?$/.test(req.query.limit) ||
          Number(req.query.limit) > 24))
    ) {
      return res.status(400).json({
        error: "Parámetros inválidos. limit debe estar entre 1 y 24.",
      });
    }
    try {
      const query = req.query.limit ? `?limit=${req.query.limit}` : "";
      const response = await fetch(`${base}${path}${query}`, {
        signal: AbortSignal.timeout(2000),
      });
      const body = await response.json();
      if (!response.ok)
        return res
          .status(response.status === 422 ? 400 : response.status)
          .json({
            error:
              typeof body.detail === "string"
                ? body.detail
                : "No se pudieron obtener las recomendaciones.",
          });
      return res.json(body);
    } catch {
      if (isStatus) return res.json({ ready: false, phase: "unavailable" });
      return res.status(503).json({
        error: "Las recomendaciones no están disponibles temporalmente.",
      });
    }
  }

  router.get("/status", (req, res) => proxy(req, res, "/status", true));
  router.get("/users/:userId/recommendations", (req, res) => {
    if (
      !/^usr_\d{4}$/.test(req.params.userId) ||
      Number(req.params.userId.slice(4)) < 1 ||
      Number(req.params.userId.slice(4)) > 2000
    ) {
      return res
        .status(400)
        .json({ error: "Usuario inválido: elegí usr_0001 a usr_2000." });
    }
    return proxy(req, res, `/users/${req.params.userId}/recommendations`);
  });
  router.get("/movies/:id/similar", (req, res) => {
    if (!/^[a-fA-F0-9]{24}$/.test(req.params.id))
      return res.status(400).json({ error: "ID de película inválido." });
    return proxy(req, res, `/movies/${req.params.id}/similar`);
  });
  return router;
}
