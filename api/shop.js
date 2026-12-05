export default async function handler(req, res) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SECRET_KEY;
  const geminiApiKey = process.env.GEMINI_API_KEY;

  if (!supabaseUrl || !supabaseKey) {
    return res.status(500).json({ error: 'Missing Supabase environment variables in Vercel.' });
  }

  const headers = {
    apikey: supabaseKey,
    Authorization: `Bearer ${supabaseKey}`,
    'Content-Type': 'application/json'
  };

  function generateAccessCode(shopName) {
    const prefix = (shopName || 'SHOP')
      .replace(/[^a-zA-Z0-9]/g, '')
      .toUpperCase()
      .slice(0, 5) || 'SHOP';
    const rand = Math.floor(1000 + Math.random() * 9000);
    return `${prefix}-${rand}`;
  }

  async function getValidShop(code) {
    const dbRes = await fetch(
      `${supabaseUrl}/rest/v1/shops?access_code=eq.${encodeURIComponent(code)}&select=id,shop_name,shop_info,tone,expires_at`,
      { headers }
    );
    const shops = await dbRes.json();
    const shop = Array.isArray(shops) ? shops[0] : null;
    if (!shop) return { error: 'Invalid access code.', status: 404 };
    if (shop.expires_at && new Date(shop.expires_at) < new Date()) {
      return { error: 'Subscription expired. Please renew your plan.', status: 403 };
    }
    return { shop };
  }

  // GET: Load shop settings + product catalog
  if (req.method === 'GET') {
    const code = (req.query.access_code || '').trim();
    if (!code) return res.status(400).json({ error: 'Access code is required.' });

    try {
      const { shop, error, status } = await getValidShop(code);
      if (error) return res.status(status).json({ error });

      const prodRes = await fetch(
        `${supabaseUrl}/rest/v1/products?shop_id=eq.${encodeURIComponent(shop.id)}&order=created_at.desc&select=id,name,price_mmk,variants,visual_details,in_stock`,
        { headers }
      );
      const products = prodRes.ok ? await prodRes.json() : [];

      return res.status(200).json({
        shop_name: shop.shop_name,
        shop_info: shop.shop_info || '',
        tone: shop.tone || 'polite_friendly',
        expires_at: shop.expires_at || null,
        products: Array.isArray(products) ? products : []
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'Server error.' });
    }
  }

  // POST: Create shop OR manage products / settings
  if (req.method === 'POST') {
    const body = req.body || {};

    // Self-serve onboarding: Create new shop with 7-day trial
    if (body.action === 'create_shop') {
      const shopName = (body.shop_name || '').trim();
      if (!shopName) {
        return res.status(400).json({ error: 'ဆိုင်အမည် (Shop Name) ထည့်ပေးပါ။' });
      }

      const customCode = (body.custom_code || '')
        .trim()
        .replace(/\s+/g, '-')
        .toUpperCase();
      const accessCode = customCode || generateAccessCode(shopName);
      const tone = body.tone || 'polite_friendly';
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

      try {
        // Check if code already exists
        const checkRes = await fetch(
          `${supabaseUrl}/rest/v1/shops?access_code=eq.${encodeURIComponent(accessCode)}&select=id`,
          { headers }
        );
        const existing = await checkRes.json();
        if (Array.isArray(existing) && existing.length > 0) {
          return res.status(409).json({
            error: `Access code "${accessCode}" ရှိပြီးသားဖြစ်နေပါသည်။ တခြား code တစ်ခု ရွေးပေးပါ။`
          });
        }

        const createRes = await fetch(`${supabaseUrl}/rest/v1/shops`, {
          method: 'POST',
          headers: { ...headers, Prefer: 'return=representation' },
          body: JSON.stringify({
            shop_name: shopName,
            access_code: accessCode,
            shop_info: '',
            tone,
            expires_at: expiresAt
          })
        });

        if (!createRes.ok) {
          const errText = await createRes.text();
          return res.status(createRes.status).json({ error: `Failed to create shop: ${errText}` });
        }

        const created = await createRes.json();
        const newShop = created[0];

        return res.status(200).json({
          success: true,
          access_code: newShop.access_code,
          shop_name: newShop.shop_name,
          tone: newShop.tone,
          expires_at: newShop.expires_at
        });
      } catch (err) {
        return res.status(500).json({ error: err.message || 'Server error.' });
      }
    }

    const code = (body.access_code || '').trim();
    if (!code) return res.status(400).json({ error: 'Access code is required.' });

    try {
      const { shop, error, status } = await getValidShop(code);
      if (error) return res.status(status).json({ error });

      // 0. One-tap photo auto-describe for Add Product
      if (body.action === 'describe_product_photo') {
        if (!geminiApiKey) {
          return res.status(500).json({ error: 'Missing GEMINI_API_KEY in Vercel.' });
        }
        if (!body.imageBase64) {
          return res.status(400).json({ error: 'Please select a product photo first.' });
        }

        const promptText = `You are helping an online shop owner catalog a product so an AI chat assistant can recognize it when customers send photos.
Look closely at the product image and write a concise, accurate visual description (1-2 short sentences, max ~45 words) covering:
- Item category & cut/fit (e.g., boxy oversized t-shirt, body-fit tee, cargo pants, hoodie, bag, shoe)
- Primary & secondary colors
- Any graphic prints, text, logos, embroidery, patterns, or notable design details
- Visible fabric/finish cues if obvious

Do not guess brand names unless clearly visible. Write naturally in clear Burmese (include key English terms in parentheses if helpful for matching, e.g., "boxy", "graphic print", "logo"). Output ONLY the description text.`;

        const gemRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${geminiApiKey}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [
                {
                  role: 'user',
                  parts: [
                    { text: promptText },
                    {
                      inlineData: {
                        mimeType: body.imageMimeType || 'image/jpeg',
                        data: body.imageBase64
                      }
                    }
                  ]
                }
              ]
            })
          }
        );

        const gemData = await gemRes.json();
        if (!gemRes.ok) {
          return res.status(gemRes.status).json({
            error: gemData?.error?.message || 'Failed to analyze product photo.'
          });
        }

        const description = (
          gemData?.candidates?.[0]?.content?.parts?.[0]?.text || ''
        ).trim();

        if (!description) {
          return res.status(500).json({ error: 'Could not generate a description from this photo.' });
        }

        return res.status(200).json({ success: true, visual_details: description });
      }

      // 1. Add new product
      if (body.action === 'add_product') {
        const name = (body.name || '').trim();
        const visual_details = (body.visual_details || '').trim();
        if (!name || !visual_details) {
          return res.status(400).json({ error: 'Product name and visual description are required.' });
        }

        const priceNum = body.price_mmk !== '' && body.price_mmk != null ? Number(body.price_mmk) : null;
        const insertRes = await fetch(`${supabaseUrl}/rest/v1/products`, {
          method: 'POST',
          headers: { ...headers, Prefer: 'return=representation' },
          body: JSON.stringify({
            shop_id: shop.id,
            name,
            price_mmk: Number.isFinite(priceNum) ? priceNum : null,
            variants: (body.variants || '').trim() || null,
            visual_details,
            in_stock: body.in_stock !== false
          })
        });

        if (!insertRes.ok) {
          const errText = await insertRes.text();
          return res.status(insertRes.status).json({ error: `Failed to add product: ${errText}` });
        }
        const created = await insertRes.json();
        return res.status(200).json({ success: true, product: created[0] });
      }

      // 2. Toggle product stock
      if (body.action === 'toggle_stock') {
        if (!body.product_id) return res.status(400).json({ error: 'Product ID required.' });
        const patchRes = await fetch(
          `${supabaseUrl}/rest/v1/products?id=eq.${encodeURIComponent(body.product_id)}&shop_id=eq.${encodeURIComponent(shop.id)}`,
          {
            method: 'PATCH',
            headers,
            body: JSON.stringify({ in_stock: Boolean(body.in_stock) })
          }
        );
        if (!patchRes.ok) return res.status(patchRes.status).json({ error: 'Failed to update stock.' });
        return res.status(200).json({ success: true });
      }

      // 3. Delete product
      if (body.action === 'delete_product') {
        if (!body.product_id) return res.status(400).json({ error: 'Product ID required.' });
        const delRes = await fetch(
          `${supabaseUrl}/rest/v1/products?id=eq.${encodeURIComponent(body.product_id)}&shop_id=eq.${encodeURIComponent(shop.id)}`,
          { method: 'DELETE', headers }
        );
        if (!delRes.ok) return res.status(delRes.status).json({ error: 'Failed to delete product.' });
        return res.status(200).json({ success: true });
      }

      // 4. Default: Update shop_info & tone
      const updateRes = await fetch(
        `${supabaseUrl}/rest/v1/shops?id=eq.${encodeURIComponent(shop.id)}`,
        {
          method: 'PATCH',
          headers,
          body: JSON.stringify({
            shop_info: body.shop_info ?? '',
            tone: body.tone || 'polite_friendly'
          })
        }
      );

      if (!updateRes.ok) {
        return res.status(updateRes.status).json({ error: 'Failed to update shop info.' });
      }

      return res.status(200).json({ success: true });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'Server error.' });
    }
  }

  return res.status(405).json({ error: 'Method not allowed' });
}
