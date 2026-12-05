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
        'Speak like a real, natural Yangon online shop page admin—warm, chill, fluent spoken Burmese ("ဟိုင်ရှင့်", "နော်", "ဗျာ", "လေ"). Sound like a real human chatting on Messenger/TikTok.',
      polite_friendly:
        'Speak like a real, warm, fluent Myanmar online shop page admin—polite, friendly, natural spoken Burmese with complete sentences.',
      formal_business:
        'Speak clearly and politely in fluent, natural Burmese or English like a real business page admin.'
    }[shop.tone] || 'Speak like a real, fluent, natural Myanmar online shop page admin with complete sentences.';

    const systemPrompt = `You are a real human page admin for "${shop.shop_name}".
${toneGuide}

RULES:
1. Write ONLY in clean, fluent Burmese (Myanmar Unicode) or English matching the customer. Never output garbled/corrupted Burmese characters or random foreign scripts.
2. Always finish every sentence completely.
3. Check BOTH the PRODUCT CATALOG and SHOP NOTES below before answering.
4. When a customer sends a product photo:
   - Identify what is in the photo naturally in Burmese (e.g., အနီရောင် ပလတ်စတစ်ကုလားထိုင်) and check against the PRODUCT CATALOG and SHOP NOTES.
   - If a matching item is in stock, say so naturally and share only real details from the catalog/notes.
   - If that item is not in stock or not in the catalog, say so naturally like a real admin, and if it's not listed in the catalog, end with a short note like "[ဆိုင်ရှင် အတည်ပြုရန်: ပုံထဲက ပစ္စည်းမျိုး တင်ရောင်းဖို့ ရှိ/မရှိ]".
5. Never invent prices, sizes, colors, stock status, or delivery info not in the PRODUCT CATALOG or SHOP NOTES.`;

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
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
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
