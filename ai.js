// Máy chủ nhỏ của Meo: giữ khoá API và gọi Gemini giúp trang web.
const MODEL = process.env.GEMINI_MODEL || "gemini-3.1-flash-lite";
const LIMIT = 20; // số lượt tối đa mỗi người trong 1 phút
const hits = new Map(); // chỉ chống bấm dồn dập, không phải bảo vệ tuyệt đối

const SYSTEM =
  "You are the engine of a language-learning app for Vietnamese learners. " +
  "Only help with language practice. Keep everything suitable for all ages. " +
  "Refuse any other use. Always answer with a single JSON object.";

let last = { at: 0, result: null }; // nhớ kết quả 1 phút để đỡ tốn lượt

async function selfTest() {
  const key = (process.env.GEMINI_API_KEY || "").trim();
  if (!key) return { ketQua: "Máy chủ chưa thấy GEMINI_API_KEY. Kiểm tra tên biến rồi Redeploy." };
  if (Date.now() - last.at < 60000) return last.result;
  let result;
  try {
    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({ contents: [{ parts: [{ text: "Say hi" }] }] }),
      }
    );
    if (r.ok) result = { ketQua: "Ổn. Khoá và mô hình đều hoạt động.", moHinh: MODEL };
    else {
      const d = await r.json().catch(() => ({}));
      const msg = String(d.error?.message || "").split(key).join("***");
      result = { ketQua: "Gemini báo lỗi", ma: r.status, chiTiet: msg, moHinh: MODEL };
    }
  } catch (e) {
    result = { ketQua: "Không gọi được Gemini", chiTiet: e.name };
  }
  last = { at: Date.now(), result };
  return result;
}

export default async function handler(req, res) {
  // Mở /api/ai bằng trình duyệt để tự kiểm tra
  if (req.method === "GET") return res.status(200).json(await selfTest());
  if (req.method !== "POST") return res.status(405).json({ error: "method" });

  // Chỉ nhận yêu cầu từ chính trang web này
  const origin = req.headers.origin;
  if (origin && new URL(origin).host !== req.headers.host) {
    return res.status(403).json({ error: "origin" });
  }

  const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0] || "?";
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < 60000);
  if (recent.length >= LIMIT) return res.status(429).json({ error: "slow down" });
  recent.push(now);
  hits.set(ip, recent);

  const prompt = req.body && req.body.prompt;
  if (typeof prompt !== "string" || !prompt || prompt.length > 20000) {
    return res.status(400).json({ error: "prompt" });
  }
  if (!process.env.GEMINI_API_KEY) {
    console.error("Thiếu biến môi trường GEMINI_API_KEY");
    return res.status(500).json({ error: "config" });
  }

  try {
    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": process.env.GEMINI_API_KEY.trim(),
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM }] },
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: "application/json" },
        }),
      }
    );
    if (!r.ok) {
      console.error("Gemini lỗi", r.status, await r.text());
      return res.status(r.status === 429 ? 429 : 502).json({ error: "ai" });
    }
    const data = await r.json();
    const text = (data.candidates?.[0]?.content?.parts || [])
      .filter((p) => !p.thought)
      .map((p) => p.text || "")
      .join("");
    return res.status(200).json(JSON.parse(text));
  } catch (e) {
    console.error(e);
    return res.status(502).json({ error: "ai" });
  }
}
