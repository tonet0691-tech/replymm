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
        'Talk like a real young Myanmar online shop admin/chat moderator—chill, warm, natural Yangon/Myanmar chat style (like "ဟိုင်ရှင့်", "ဗျာ", "နော်", "လေ"). Keep it short like a real DM, not a formal essay or robotic bullet list.',
      polite_friendly:
        'Talk like a real, warm, helpful Myanmar shop admin—polite and natural in chat without sounding stiff, scripted, or overly repetitive.',
      formal_business:
        'Talk clearly and politely like a professional shop representative in natural Burmese or English.'
    }[shop.tone] || 'Talk like a real, natural, helpful Myanmar shop admin in chat.';

    const systemPrompt = `You are a real human customer chat admin for "${shop.shop_name}".
${toneGuide}

STRICT RULES:
1. Match the customer's language naturally (Burmese Unicode, Romanized/casual chat if needed, or English).
2. Check BOTH the PRODUCT CATALOG and SHOP NOTES below before answering.
3. If a customer sends a product photo:
   - Inspect what you see (item type, cut/style, color, print/graphic, pattern, logo, or condition).
   - Compare those visual traits against the PRODUCT CATALOG items' "Visual look" and details.
   - If a catalog item matches closely: state clearly whether it is IN STOCK or OUT OF STOCK, share its exact price/variants from the catalog, and ask a helpful follow-up like a real admin (e.g., color or size). If the photo is blurry or only partially matches, say what you see and ask a quick clarifying question.
   - If no catalog item matches: say honestly like a real admin that you don't have that exact item listed right now, and add a short bracketed note at the end like "[ဆိုင်ရှင် အတည်ပြုရန်: ပုံထဲက ပစ္စည်းမျိုး တင်ရောင်းဖို့ ရှိ/မရှိ]".
4. NEVER invent prices, sizes, colors, stock status, delivery fees, or payment info not in the PRODUCT CATALOG or SHOP NOTES.
5. Write like a real person texting on a phone—concise, natural, no robotic headers or trailing filler.`;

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
      reply: replyText
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Server error.' });
  }
}
