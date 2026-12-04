export default async function handler(req, res) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SECRET_KEY;

  if (!supabaseUrl || !supabaseKey) {
    return res.status(500).json({ error: 'Missing Supabase environment variables in Vercel.' });
  }

  const headers = {
    apikey: supabaseKey,
    Authorization: `Bearer ${supabaseKey}`,
    'Content-Type': 'application/json'
  };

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
        products: Array.isArray(products) ? products : []
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'Server error.' });
    }
  }

  // POST: Save shop settings OR manage products (add_product, toggle_stock, delete_product)
  if (req.method === 'POST') {
    const body = req.body || {};
    const code = (body.access_code || '').trim();
    if (!code) return res.status(400).json({ error: 'Access code is required.' });

    try {
      const { shop, error, status } = await getValidShop(code);
      if (error) return res.status(status).json({ error });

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
