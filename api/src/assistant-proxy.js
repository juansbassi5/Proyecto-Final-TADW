import { Router } from "express";

export function assistantRouter() {
  const router = Router();
  const base = process.env.ASSISTANT_URL || "http://assistant:8001";
  const proxy = (path) => async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (Object.keys(req.query).length)
      return res.status(400).json({ error: "Parámetros desconocidos." });
    try {
      const response = await fetch(
        `${base}${typeof path === "function" ? path(req) : path}`,
        {
          method: req.method,
          signal: AbortSignal.timeout(8000),
          ...(req.method === "POST"
            ? {
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(req.body),
              }
            : {}),
        },
      );
      res.status(response.status).json(await response.json());
    } catch {
      res.status(503).json({
        error:
          "La traducción y el chat no están disponibles temporalmente. Podés seguir explorando el catálogo.",
      });
    }
  };
  router.get("/status", proxy("/status"));
  router.post("/translations", proxy("/translations"));
  router.post("/titles", proxy("/titles"));
  router.post("/chat", proxy("/chat"));
  router.get(
    "/jobs/:id",
    (req, res, next) =>
      /^[a-f0-9]{64}$/.test(req.params.id)
        ? next()
        : res.status(400).json({ error: "Consulta inválida." }),
    proxy((req) => `/jobs/${req.params.id}`),
  );
  return router;
}
