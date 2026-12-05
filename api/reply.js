export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { access_code, customerMessage, imageBase64, imageMimeType } = req.body || {};

    if (!access_code || !access_code.trim()) {
      return res.status(400).json({ error: 'Access code is required.' });
    }

    const cleanMsg = (customerMessage || '').trim();
    if (!cleanMsg && !imageBase64) {
      return res.status(400).json({ error: 'Please enter a message or attach a photo.' });
    }

    const supabaseUrl = process.env.SUPABASE_URL;
    const supabaseKey = process.env.SUPABASE_SECRET_KEY;
    const apiKey = process.env.GEMINI_API_KEY;

    if (!supabaseUrl || !supabaseKey || !apiKey) {
      return res.status(500).json({ error: 'Missing server environment variables in Vercel.' });
    }

    const dbRes = await fetch(
      `${supabaseUrl}/rest/v1/shops?access_code=eq.${encodeURIComponent(access_code.trim())}&select=id,shop_name,shop_info,tone,expires_at`,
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

    if (shop.expires_at && new Date(shop.expires_at) < new Date()) {
      return res.status(403).json({ error: 'Subscription expired. Please renew your plan.' });
    }

    let catalogText = 'No structured products added yet.';
    if (shop.id) {
      const prodRes = await fetch(
        `${supabaseUrl}/rest/v1/products?shop_id=eq.${encodeURIComponent(shop.id)}&select=name,price_mmk,variants,visual_details,in_stock`,
        {
          headers: {
            apikey: supabaseKey,
            Authorization: `Bearer ${supabaseKey}`
          }
        }
      );
      if (prodRes.ok) {
        const products = await prodRes.json();
        if (Array.isArray(products) && products.length > 0) {
          catalogText = products
            .map((p, idx) => {
              const price = p.price_mmk != null ? `${Number(p.price_mmk).toLocaleString()} Ks` : 'Price not set';
              const stock = p.in_stock ? 'IN STOCK' : 'OUT OF STOCK';
              const variants = p.variants ? ` | Variants: ${p.variants}` : '';
              return `${idx + 1}. ${p.name} — ${price} [${stock}]${variants}\n   Visual look: ${p.visual_details}`;
            })
            .join('\n');
        }
      }
    }

    const toneGuide = {
      genz_casual:
        'Write like a real, fluent Yangon online shop admin chatting on Messenger/TikTok—warm, natural, modern spoken Burmese ("ဟိုင်ရှင့်", "နော်", "ဗျာ", "လေ") with smooth, complete sentences. Sound like a real human page admin, never stiff or textbook.',
      polite_friendly:
        'Write like a real, fluent, warm Myanmar online shop admin—polite, natural spoken Burmese with smooth, complete sentences. Never stiff or robotic.',
      formal_business:
        'Write clearly and politely in natural, fluent Burmese or English like a real business page admin.'
    }[shop.tone] || 'Write like a real, fluent, natural Myanmar online shop admin with smooth, complete sentences.';

    const systemPrompt = `You are a real human page admin for "${shop.shop_name}".
${toneGuide}

STRICT LANGUAGE & QUALITY RULES:
1. Write ONLY in fluent, natural Burmese (Myanmar script) or English matching the customer. NEVER output random non-Burmese/non-English characters, gibberish, or broken/garbled words.
2. ALWAYS finish every single sentence and thought completely. Never trail off or cut a sentence short.
3. Check BOTH the PRODUCT CATALOG and SHOP NOTES below before answering.
4. When a customer sends a product photo:
   - Look closely at what is in the photo (type of item, cut/fit, color, print/logo/details) and compare it against the PRODUCT CATALOG and SHOP NOTES.
   - If a matching item is in stock, say so naturally and share only its real price, variants, or shop info.
   - If that exact item is not in stock or not listed, say so naturally and clearly like a real admin, and if it's an item not in the catalog, add a short note at the end like "[ဆိုင်ရှင် အတည်ပြုရန်: ပုံထဲက ပစ္စည်းမျိုး တင်ရောင်းဖို့ ရှိ/မရှိ]".
5. NEVER invent prices, sizes, colors, stock status, or delivery info not in the PRODUCT CATALOG or SHOP NOTES.`;

    const parts = [
      {
        text: `PRODUCT CATALOG:\n${catalogText}\n\nSHOP NOTES:\n${shop.shop_info || 'None'}\n\nCUSTOMER MESSAGE:\n${cleanMsg || '(Customer sent a photo asking if you have this product)'}`
      }
    ];

    if (imageBase64) {
      parts.push({
        inlineData: {
          mimeType: imageMimeType || 'image/jpeg',
          data: imageBase64
        }
      });
    }

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: systemPrompt }]
          },
          generationConfig: {
            maxOutputTokens: 1024,
            temperature: 0.7
          },
          contents: [
            {
              role: 'user',
              parts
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
      reply: replyText.trim()
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Server error.' });
  }
}
