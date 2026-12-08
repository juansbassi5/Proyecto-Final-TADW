import { setTimeout as wait } from "node:timers/promises";

export const endpoint = "https://generativelanguage.googleapis.com/v1beta";
export const defaultModel = "gemini-3.1-flash-lite";

async function call(base, model, body, { timeout = 90000, retries = 2 } = {}) {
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
    if (![429, 503].includes(response.status) || attempt >= retries)
      throw new Error("Gemini respondió HTTP " + response.status);
    const seconds = Number(response.headers.get("retry-after")) || 5 * (attempt + 1);
    if (seconds > 60) throw new Error("Cuota temporal de Gemini agotada. Reintentar más tarde.");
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
  const result = await call(base, model, {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: JSON.stringify(data) }] }],
    generationConfig: {
      responseMimeType: "application/json", responseJsonSchema: schema,
      maxOutputTokens: Math.max(tokens, 2048), temperature: 0,
    },
  }, options);
  const candidate = result.candidates?.[0];
  if (candidate?.finishReason !== "STOP") throw new Error("Gemini no completó la respuesta.");
  return JSON.parse(candidate.content.parts.filter(p => !p.thought).map(p => p.text || "").join(""));
}
