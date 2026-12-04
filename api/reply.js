export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { access_code, customerMessage } = req.body || {};

    if (!access_code || !access_code.trim()) {
      return res.status(400).json({ error: 'Access code is required.' });
    }

    if (!customerMessage || !customerMessage.trim()) {
      return res.status(400).json({ error: 'Please enter a customer message.' });
    }

    const supabaseUrl = process.env.SUPABASE_URL;
    const supabaseKey = process.env.SUPABASE_SECRET_KEY;
    const apiKey = process.env.GEMINI_API_KEY;

    if (!supabaseUrl || !supabaseKey || !apiKey) {
      return res.status(500).json({ error: 'Missing server environment variables in Vercel.' });
    }

    // 1. Look up the shop in Supabase by access_code
    const dbRes = await fetch(
      `${supabaseUrl}/rest/v1/shops?access_code=eq.${encodeURIComponent(access_code.trim())}&select=shop_name,shop_info,tone,expires_at`,
      {
        headers: {
          apikey: supabaseKey,
          Authorization: `Bearer ${supabaseKey}`
        }
      }
    );

    const shops = await dbRes.json();
    const shop = Array.isArray(shops) ? shops[0] : null;

    if (!shop) {
      return res.status(404).json({ error: 'Invalid access code.' });
    }

    // 2. Check if their 30-day subscription is still active
    if (shop.expires_at && new Date(shop.expires_at) < new Date()) {
      return res.status(403).json({ error: 'Subscription expired. Please renew your plan.' });
    }

    // 3. Build prompt using the shop's saved info & tone
    const systemPrompt = `You are a helpful, polite, and natural Burmese customer service assistant for "${shop.shop_name}".
Tone style: ${shop.tone || 'polite_friendly'}.

STRICT RULES:
1. Reply in natural, friendly, professional Burmese (Myanmar Unicode) suitable for TikTok Shop, Facebook Messenger, or Viber customers (or English if the customer writes in English).
2. Answer ONLY using the exact Shop & Product Information provided below.
3. NEVER invent, guess, or assume prices, stock availability, sizes, colors, delivery fees, or payment methods that are not explicitly listed below.
4. If the customer asks about something missing or unclear in the shop info, clearly tell the seller in a short bracketed note at the end like "[ဆိုင်ရှင် အတည်ပြုရန်: ...]" that this detail needs confirmation from the shop owner before sending, and do NOT make up an answer.
5. Keep replies clear, warm, and ready to copy-paste.`;

    const userPrompt = `SHOP & PRODUCT INFORMATION:
${shop.shop_info || 'No shop info provided yet.'}

CUSTOMER MESSAGE:
${customerMessage}`;

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${apiKey}`,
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
          ]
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

    return res.status(200).json({
      shop_name: shop.shop_name,
      reply: replyText
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Server error.' });
  }
}
