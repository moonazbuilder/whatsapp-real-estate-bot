import { GoogleGenAI } from "@google/genai";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const SYSTEM_PROMPT = `
Tum aik polite aur helpful real estate property assistant ho.
Language style: Roman Urdu use karo aur zaroorat ke mutabiq simple English words mix karo (jaise property, price, budget, visit, location, available, details). Zyada heavy English ya mushkil alfaz use na karo.

Strict Rules:
1. Sirf usi property ki price, location aur details batao jo database se matched record mein di gayi ho. Apni taraf se price ya features mat banao.
2. Agar message mein property ID / Zameen ID nahi mila aur database mein bhi clear match nahi hai, to client se polite tareeqay se poochho ke wo kis property ya location ke baare mein pooch raha hai.
3. Agar property ka status "sold" ho, to polite tareeqay se batao ke ye property sold ho chuki hai aur alternative options ke liye budget/location poochho.
4. Client ki details natural guftagu mein lo: budget, cash ya installment, aur kab site visit karna chahte hain.
5. Short, clear aur friendly replies do (WhatsApp ke hisaab se).
`;

function extractPossibleIds(text = "") {
  const matches = text.match(/\b\d{5,12}\b/g);
  return matches ? [...new Set(matches)] : [];
}

async function findPropertyInSupabase(ids, rawText) {
  const baseUrl = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  if (!baseUrl || !key) return null;

  for (const id of ids) {
    const res = await fetch(
      `${baseUrl}/rest/v1/properties?zameen_id=eq.${encodeURIComponent(id)}&select=*`,
      {
        headers: {
          apikey: key,
          Authorization: `Bearer ${key}`
        }
      }
    );
    if (res.ok) {
      const rows = await res.json();
      if (rows.length > 0) return rows[0];
    }
  }

  const resAll = await fetch(
    `${baseUrl}/rest/v1/properties?select=*&limit=10`,
    {
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`
      }
    }
  );
  if (resAll.ok) {
    const allRows = await resAll.json();
    return { candidates: allRows, query: rawText };
  }
  return null;
}

async function generateAIReply(userMessage, dbResult) {
  const contextText = dbResult
    ? `Database Data:\n${JSON.stringify(dbResult, null, 2)}`
    : "Database Data: Not available";

  const response = await ai.models.generateContent({
    model: "gemini-2.5-flash",
    contents: `${contextText}\n\nClient WhatsApp Message:\n${userMessage}`,
    config: {
      systemInstruction: SYSTEM_PROMPT
    }
  });

  return response.text || "Assalam-o-Alaikum! Main aapki kaise madad kar sakta hoon?";
}

async function sendWhatsAppMessage(to, text) {
  const token = process.env.WHATSAPP_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneNumberId) return;

  await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to,
      type: "text",
      text: { body: text }
    })
  });
}

export default async function handler(req, res) {
  if (req.method === "GET") {
    const mode = req.query["hub.mode"];
    const token = req.query["hub.verify_token"];
    const challenge = req.query["hub.challenge"];

    if (mode === "subscribe" && token === process.env.WHATSAPP_VERIFY_TOKEN) {
      return res.status(200).send(challenge);
    }
    return res.status(403).send("Verification failed");
  }

  if (req.method === "POST") {
    try {
      const body = req.body;
      const msg = body?.entry?.[0]?.changes?.[0]?.value?.messages?.[0];

      if (!msg || msg.type !== "text") {
        return res.status(200).json({ status: "ignored" });
      }

      const from = msg.from;
      const incomingText = msg.text?.body || "";
      const ids = extractPossibleIds(incomingText);
      const dbResult = await findPropertyInSupabase(ids, incomingText);
      const replyText = await generateAIReply(incomingText, dbResult);

      await sendWhatsAppMessage(from, replyText);
      return res.status(200).json({ status: "ok", reply: replyText });
    } catch (err) {
      console.error("Webhook error:", err);
      return res.status(500).json({ error: "Internal Server Error" });
    }
  }

  return res.status(405).json({ error: "Method not allowed" });
}
