export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { shopInfo, customerMessage } = req.body || {};

    if (!customerMessage || !customerMessage.trim()) {
      return res.status(400).json({ error: 'Please enter a customer message.' });
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return res.status(500).json({ error: 'GEMINI_API_KEY is missing in Vercel settings.' });
    }

    const systemPrompt = `You are a helpful, polite, and natural Burmese customer service assistant for an online shop in Myanmar.

STRICT RULES:
1. Reply in natural, friendly, professional Burmese (Myanmar Unicode) suitable for Facebook Messenger or Viber customers.
2. Answer ONLY using the exact Shop & Product Information provided below.
3. NEVER invent, guess, or assume prices, stock availability, sizes, colors, delivery fees, or payment methods that are not explicitly listed below.
4. If the customer asks about something missing or unclear in the shop info, clearly tell the seller in Burmese (or a short bracketed note at the end like "[ဆိုင်ရှင် အတည်ပြုရန်: ...]") that this detail needs confirmation from the shop owner before sending, and do NOT make up an answer.
5. Keep replies clear, warm, and ready to copy-paste.`;

    const userPrompt = `SHOP & PRODUCT INFORMATION:
${shopInfo || 'No shop info provided yet.'}

CUSTOMER MESSAGE:
${customerMessage}`;

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: systemPrompt }]
          },
          contents: [
            {
              role: 'user',
              parts: [{ text: userPrompt }]
            }
          ],
          generationConfig: {
            temperature: 0.2
          }
        })
      }
    );

    const data = await response.json();

    if (!response.ok) {
      return res.status(response.status).json({
        error: data?.error?.message || 'Gemini API request failed.'
      });
    }

    const replyText =
      data?.candidates?.[0]?.content?.parts?.[0]?.text ||
      'No reply generated. Please try again.';

    return res.status(200).json({ reply: replyText });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Server error.' });
  }
}
