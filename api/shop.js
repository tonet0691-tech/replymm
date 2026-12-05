import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  try {
    const body = req.body || {};
    const action = req.method === 'GET' ? req.query.action : body.action;

    // 1. Create a new shop with a 7-day free trial
    if (action === 'create_shop') {
      const { shop_name, access_code } = body;
      if (!shop_name || !access_code) {
        return res.status(400).json({ error: 'Shop name and access code are required.' });
      }

      const cleanCode = access_code.trim();
      const { data: existing } = await supabase
        .from('shops')
        .select('id')
        .eq('access_code', cleanCode)
        .maybeSingle();

      if (existing) {
        return res.status(400).json({ error: 'This Access Code is already taken. Try another one.' });
      }

      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

      const { data: shop, error } = await supabase
        .from('shops')
        .insert({
          shop_name: shop_name.trim(),
          access_code: cleanCode,
          tone: 'friendly',
          delivery_rules: 'ရန်ကုန် ၃,၀၀၀ Ks (အိမ်ရောက်ငွေချေရ) / နယ်မြို့ ၄,၅၀၀ Ks (ငွေကြိုလွှဲ)',
          expires_at: expiresAt
        })
        .select()
        .single();

      if (error) throw error;
      return res.status(200).json({ shop, products: [] });
    }

    // 2. Load shop & products by Access Code
    if (action === 'get_shop') {
      const code = (req.query.access_code || body.access_code || '').trim();
      if (!code) return res.status(400).json({ error: 'Access code is required.' });

      const { data: shop, error } = await supabase
        .from('shops')
        .select('*')
        .eq('access_code', code)
        .maybeSingle();

      if (error) throw error;
      if (!shop) return res.status(404).json({ error: 'Invalid Access Code.' });

      const { data: products, error: prodErr } = await supabase
        .from('products')
        .select('*')
        .eq('shop_id', shop.id)
        .order('created_at', { ascending: false });

      if (prodErr) throw prodErr;
      return res.status(200).json({ shop, products: products || [] });
    }

    // 3. Update shop settings (tone, delivery rules, shop name)
    if (action === 'update_shop') {
      const { shop_id, shop_name, tone, delivery_rules } = body;
      const { data: shop, error } = await supabase
        .from('shops')
        .update({ shop_name, tone, delivery_rules })
        .eq('id', shop_id)
        .select()
        .single();

      if (error) throw error;
      return res.status(200).json({ shop });
    }

    // 4. Add a new product with stock_qty
    if (action === 'add_product') {
      const { shop_id, name, price, variants, visual_details, stock_qty } = body;
      const qty = Math.max(0, parseInt(stock_qty ?? 10, 10) || 0);

      const { data: product, error } = await supabase
        .from('products')
        .insert({
          shop_id,
          name: name.trim(),
          price: price.trim(),
          variants: (variants || '').trim(),
          visual_details: (visual_details || '').trim(),
          stock_qty: qty,
          in_stock: qty > 0
        })
        .select()
        .single();

      if (error) throw error;
      return res.status(200).json({ product });
    }

    // 5. Edit an existing product (name, price, variants, visual_details, stock_qty)
    if (action === 'update_product') {
      const { product_id, name, price, variants, visual_details, stock_qty } = body;
      const qty = Math.max(0, parseInt(stock_qty ?? 0, 10) || 0);

      const { data: product, error } = await supabase
        .from('products')
        .update({
          name: name.trim(),
          price: price.trim(),
          variants: (variants || '').trim(),
          visual_details: (visual_details || '').trim(),
          stock_qty: qty,
          in_stock: qty > 0
        })
        .eq('id', product_id)
        .select()
        .single();

      if (error) throw error;
      return res.status(200).json({ product });
    }

    // 6. Quick Toggle In Stock / Out of Stock
    if (action === 'toggle_stock') {
      const { product_id, in_stock, current_qty } = body;
      const newQty = in_stock ? (current_qty > 0 ? current_qty : 10) : 0;

      const { data: product, error } = await supabase
        .from('products')
        .update({
          in_stock,
          stock_qty: newQty
        })
        .eq('id', product_id)
        .select()
        .single();

      if (error) throw error;
      return res.status(200).json({ product });
    }

    // 7. Delete a product
    if (action === 'delete_product') {
      const { product_id } = body;
      const { error } = await supabase
        .from('products')
        .delete()
        .eq('id', product_id);

      if (error) throw error;
      return res.status(200).json({ success: true });
    }

    // 8. One-tap AI visual auto-description from product photo
    if (action === 'describe_image') {
      const { image_base64, mime_type } = body;
      if (!image_base64) return res.status(400).json({ error: 'No image provided.' });

      const geminiRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${process.env.GEMINI_API_KEY}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  {
                    text: 'Describe this product photo briefly in natural Burmese (with key English color/material/logo words in parentheses) so an AI shop assistant can recognize it when customers send a screenshot. Keep it to 1-2 short sentences. Output ONLY the description.'
                  },
                  {
                    inline_data: {
                      mime_type: mime_type || 'image/jpeg',
                      data: image_base64
                    }
                  }
                ]
              }
            ],
            generationConfig: { maxOutputTokens: 300, temperature: 0.2 }
          })
        }
      );

      const geminiData = await geminiRes.json();
      const description =
        geminiData?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';

      return res.status(200).json({ description });
    }

    return res.status(400).json({ error: 'Unknown action' });
  } catch (err) {
    console.error('shop.js error:', err);
    return res.status(500).json({ error: err.message || 'Server error' });
  }
}
