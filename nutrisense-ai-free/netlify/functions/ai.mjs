import { getStore } from "@netlify/blobs";
const reply = (status, data) => Response.json(data, { status });

export default async (req, context) => {
  if (req.method !== "POST") return reply(405, { error: "Use POST." });
  const origin = req.headers.get("origin");
  if (origin && new URL(origin).host !== new URL(req.url).host) return reply(403, { error: "Not allowed." });
  const key = process.env.GEMINI_API_KEY;
  if (!key) return reply(500, { error: "The owner has not added the AI key yet." });

  let body;
  try { body = await req.json(); } catch { return reply(400, { error: "Bad request." }); }
  const { messages, image } = body;
  if (!Array.isArray(messages) || !messages.length || JSON.stringify(messages).length > 30000 || (image && image.length > 4e6))
    return reply(400, { error: "That request is too large." });

  // Daily caps protect your bill: scans and chats both count.
  const store = getStore({ name: "usage", consistency: "strong" });
  const day = new Date().toISOString().slice(0, 10);
  const userKey = `${day}/${context.ip}`, allKey = `${day}/all`;
  const mine = Number(await store.get(userKey)) || 0, all = Number(await store.get(allKey)) || 0;
  if (mine >= Number(process.env.USER_DAILY_LIMIT || 10) || all >= Number(process.env.TOTAL_DAILY_LIMIT || 100))
    return reply(429, { error: "Today's limit is reached. Please try again tomorrow." });
  await store.set(userKey, String(mine + 1));
  await store.set(allKey, String(all + 1));

  const contents = messages.map(m => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: String(m.content) }] }));
  if (image) contents[0].parts.unshift({ inline_data: { mime_type: "image/jpeg", data: image } });

  const model = process.env.GEMINI_MODEL || "gemini-3.8-flash";
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": key, "content-type": "application/json" },
    body: JSON.stringify({ contents, generationConfig: { maxOutputTokens: 12000, ...(image && { responseMimeType: "application/json" }) } })
  });
  if (r.status === 429) return reply(429, { error: "The free AI limit is used up. Please try again later." });
  if (!r.ok) { console.log(r.status, await r.text()); return reply(502, { error: "AI is not available right now." }); }
  const data = await r.json();
  const text = (data.candidates?.[0]?.content?.parts || []).filter(p => !p.thought).map(p => p.text || "").join("");
  return text ? reply(200, { text }) : reply(502, { error: "AI could not read that. Please try another photo." });
};
export const config = { path: "/api/ai", rateLimit: { windowLimit: 8, windowSize: 60, aggregateBy: ["ip", "domain"] } };
