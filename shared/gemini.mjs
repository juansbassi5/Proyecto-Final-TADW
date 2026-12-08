import { setTimeout as wait } from "node:timers/promises";

export const endpoint = "https://generativelanguage.googleapis.com/v1beta";
export const defaultModel = "gemini-flash-lite-latest";

async function readErrorDetail(response) {
  try {
    const text = await response.text?.();
    if (!text) return "";
    const parsed = JSON.parse(text);
    return parsed?.error?.message || "";
  } catch {
    return "";
  }
}

function buildHttpError(status, detail) {
  const isAuth =
    status === 401 ||
    status === 403 ||
    (status === 400 && /api[_ ]?key|unauthenticated|permission/i.test(detail));
  if (isAuth) {
    return Object.assign(
      new Error(`Credenciales de Gemini inválidas o sin permisos (HTTP ${status}).`),
      { status, category: "auth" },
    );
  }
  if (status === 429) {
    return Object.assign(
      new Error("Cuota temporal de Gemini agotada (HTTP 429). Reintentar más tarde."),
      { status, category: "quota" },
    );
  }
  if (status === 503) {
    return Object.assign(
      new Error("Modelo de Gemini temporalmente no disponible por alta demanda (HTTP 503)."),
      { status, category: "unavailable" },
    );
  }
  return Object.assign(new Error("Gemini respondió HTTP " + status), { status });
}

async function call(base, model, body, { timeout = 35000, retries = 4 } = {}) {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) throw new Error("Falta GEMINI_API_KEY en el archivo .env.");
  const url = base + "/models/" + encodeURIComponent(model) + (body ? ":generateContent" : "");
  for (let attempt = 0; ; attempt++) {
    let response;
    try {
      response = await fetch(url, {
        method: body ? "POST" : "GET",
        headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(timeout),
      });
    } catch (error) {
      if (error.name === "TimeoutError" && attempt === 0 && retries > 0) continue;
      throw error;
    }
    if (response.ok) return response.json();
    const detail = await readErrorDetail(response);
    const dailyQuota = response.status === 429 && /per\s*day|daily/i.test(detail);
    if (![429, 503].includes(response.status) || dailyQuota || attempt >= retries)
      throw buildHttpError(response.status, detail);
    const fallbackDelay = response.status === 503 ? 2 * (attempt + 1) : 5 * (attempt + 1);
    const seconds = Number(response.headers?.get?.("retry-after")) || fallbackDelay;
    if (seconds > 60) throw buildHttpError(response.status, detail);
    await wait(seconds * 1000);
  }
}

export async function modelVersion(base, model) {
  const metadata = await call(base, model);
  if (!metadata.supportedGenerationMethods?.includes("generateContent"))
    throw new Error("El modelo configurado no admite generateContent.");
  return ["gemini", model, metadata.version || model].join(":");
}

export async function generateJson(base, model, system, data, schema, tokens, options) {
  const buildBody = (withThinking) => {
    const generationConfig = {
      responseMimeType: "application/json",
      responseJsonSchema: schema,
      maxOutputTokens: Math.max(tokens, 2048),
      temperature: 0,
    };
    if (withThinking && options?.thinkingBudget !== undefined) {
      generationConfig.thinkingConfig = { thinkingBudget: options.thinkingBudget };
    }
    return {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: JSON.stringify(data) }] }],
      generationConfig,
    };
  };
  let result;
  try {
    result = await call(base, model, buildBody(true), options);
  } catch (error) {
    if (
      options?.thinkingBudget !== undefined &&
      error.status === 400 &&
      error.category !== "auth"
    ) {
      result = await call(base, model, buildBody(false), options);
    } else {
      throw error;
    }
  }
  const candidate = result.candidates?.[0];
  if (candidate?.finishReason !== "STOP") throw new Error("Gemini no completó la respuesta.");
  return JSON.parse(candidate.content.parts.filter(p => !p.thought).map(p => p.text || "").join(""));
}
