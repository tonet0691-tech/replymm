export default async function handler(req, res) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SECRET_KEY;

  if (!supabaseUrl || !supabaseKey) {
    return res.status(500).json({ error: 'Missing Supabase environment variables in Vercel.' });
  }

  // GET: Load shop info & tone by access_code
  if (req.method === 'GET') {
    const access_code = (req.query.access_code || '').trim();
    if (!access_code) {
      return res.status(400).json({ error: 'Access code is required.' });
    }

    try {
      const dbRes = await fetch(
        `${supabaseUrl}/rest/v1/shops?access_code=eq.${encodeURIComponent(access_code)}&select=shop_name,shop_info,tone,expires_at`,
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

      return res.status(200).json({
        shop_name: shop.shop_name,
        shop_info: shop.shop_info || '',
        tone: shop.tone || 'polite_friendly'
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'Server error.' });
    }
  }

  // POST: Save updated shop_info & tone
  if (req.method === 'POST') {
    const { access_code, shop_info, tone } = req.body || {};
    const code = (access_code || '').trim();

    if (!code) {
      return res.status(400).json({ error: 'Access code is required.' });
    }

    try {
      // Check subscription before allowing updates
      const checkRes = await fetch(
        `${supabaseUrl}/rest/v1/shops?access_code=eq.${encodeURIComponent(code)}&select=id,expires_at`,
        {
          headers: {
            apikey: supabaseKey,
            Authorization: `Bearer ${supabaseKey}`
          }
        }
      );
      const shops = await checkRes.json();
      const shop = Array.isArray(shops) ? shops[0] : null;

      if (!shop) {
        return res.status(404).json({ error: 'Invalid access code.' });
      }

      if (shop.expires_at && new Date(shop.expires_at) < new Date()) {
        return res.status(403).json({ error: 'Subscription expired. Please renew your plan.' });
      }

      const updateRes = await fetch(
        `${supabaseUrl}/rest/v1/shops?access_code=eq.${encodeURIComponent(code)}`,
        {
          method: 'PATCH',
          headers: {
            apikey: supabaseKey,
            Authorization: `Bearer ${supabaseKey}`,
            'Content-Type': 'application/json',
            Prefer: 'return=representation'
          },
          body: JSON.stringify({
            shop_info: shop_info ?? '',
            tone: tone || 'polite_friendly'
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
