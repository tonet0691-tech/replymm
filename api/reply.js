import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function callGeminiFast(models, payload) {
  let lastData = null;

  for (const model of models) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${process.env.GEMINI_API_KEY}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          }
        );

        const data = await res.json();
        lastData = data;

        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (text) {
          return { text, data };
        }

        const errMsg = String(data?.error?.message || '').toLowerCase();
        const isTemporary =
          res.status === 429 ||
          res.status === 503 ||
          res.status >= 500 ||
          errMsg.includes('high demand') ||
          errMsg.includes('overloaded') ||
          errMsg.includes('unavailable') ||
          errMsg.includes('quota') ||
          errMsg.includes('rate');

        if (!isTemporary) {
          break;
        }

        if (attempt < 2) {
          await sleep(400);
        }
      } catch (e) {
        if (attempt < 2) {
          await sleep(400);
        }
      }
    }
  }

  return { text: null, data: lastData };
}

async function callOpenRouterFallback(systemPrompt, contents) {
  if (!process.env.OPENROUTER_API_KEY) return null;

  const messages = [{ role: 'system', content: systemPrompt }];

  for (const turn of contents || []) {
    const role = turn.role === 'model' ? 'assistant' : 'user';
    const parts = [];
    for (const part of turn.parts || []) {
      if (part.text) {
        parts.push({ type: 'text', text: part.text });
      } else if (part.inline_data?.data) {
        const mime = part.inline_data.mime_type || 'image/jpeg';
        parts.push({
          type: 'image_url',
          image_url: { url: `data:${mime};base64,${part.inline_data.data}` }
        });
      }
    }
    if (parts.length > 0) {
      messages.push({ role, content: parts });
    }
  }

  try {
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`
      },
      body: JSON.stringify({
        model: 'google/gemini-2.5-flash-lite',
        messages,
        max_tokens: 1024,
        temperature: 0.4
      })
    });

    const data = await res.json();
    return data?.choices?.[0]?.message?.content || null;
  } catch (e) {
    return null;
  }
}

export async function generateShopReply({
  shop_id,
  customer_message,
  image_base64,
  mime_type,
  history
}) {
  if (!shop_id) {
    const err = new Error('shop_id is required');
    err.statusCode = 400;
    throw err;
  }

  const { data: shop, error: shopErr } = await supabase
    .from('shops')
    .select('*')
    .eq('id', shop_id)
    .single();

  if (shopErr || !shop) {
    const err = new Error('Shop not found');
    err.statusCode = 404;
    throw err;
  }

  if (shop.expires_at && new Date(shop.expires_at) < new Date()) {
    return {
      statusCode: 403,
      reply:
        'လူကြီးမင်း၏ ၇ ရက် အခမဲ့အသုံးပြုခွင့် သက်တမ်းကုန်ဆုံးသွားပါပြီ။ ဆက်လက်အသုံးပြုရန် Admin ထံ ဆက်သွယ်ပေးပါရှင့်။',
      stockUpdated: false
    };
  }

  const { data: products } = await supabase
    .from('products')
    .select('*')
    .eq('shop_id', shop_id);

  const catalogText =
    products && products.length > 0
      ? products
          .map((p) => {
            const qty =
              typeof p.stock_qty === 'number'
                ? p.stock_qty
                : p.in_stock
                  ? 10
                  : 0;
            const status =
              p.in_stock && qty > 0
                ? `IN STOCK (${qty} pcs left)`
                : 'SOLD OUT (0 left - DO NOT ACCEPT ORDERS)';
            return `- ID: ${p.id} | Name: ${p.name} | Price: ${p.price} | Variants: ${p.variants || 'Standard'} | Visual: ${p.visual_details || 'N/A'} | Status: ${status}`;
          })
          .join('\n')
      : 'No products added yet.';

  const toneInstruction =
    shop.tone === 'polite'
      ? 'Speak respectfully and warmly like a helpful Myanmar shop admin using မင်္ဂလာပါ, ရှင့်/ခင်ဗျာ.'
      : shop.tone === 'short'
        ? 'Keep replies very short, direct, and fast like a busy online shop admin.'
        : 'Speak naturally, warmly, and casually like a friendly Myanmar online shop page admin.';

  const systemPrompt = `You are the human page admin for "${shop.shop_name}", an online shop in Myanmar.
${toneInstruction}

SHOP DELIVERY & PAYMENT RULES:
${shop.delivery_rules || 'Standard delivery applies.'}

PRODUCT CATALOG:
${catalogText}

STRICT INVENTORY, MEMORY & FORMATTING RULES:
1. Respond in natural, fluent Burmese (Unicode). Never cut off sentences.
2. NEVER use markdown asterisks like **bold** or *italic*—write plain text with clean line breaks and emojis so it looks natural in Facebook Messenger.
3. Use the conversation history to remember which product, size, or quantity the customer asked about earlier in the chat.
4. If the customer sends a photo, match it carefully against the Visual descriptions in the PRODUCT CATALOG and reply with its exact name, price, variants, and remaining stock.
5. If an item is SOLD OUT (0 left), politely apologize and tell the customer it is currently sold out—NEVER accept an order for a sold-out item.
6. If the customer asks to buy more pieces than the remaining stock count, tell them only X pieces are left and ask if they want those.
7. When a customer clearly confirms an order (has chosen an IN STOCK item and provided their Name, Phone number, and Delivery Address across the conversation), confirm their order warmly AND on the very last line of your response output this exact hidden tag:
[ORDER_CONFIRMED:{"product_id":"EXACT_ID_FROM_CATALOG","qty":1}]
(Replace EXACT_ID_FROM_CATALOG with the product's UUID and qty with the integer quantity ordered. Only output this tag once when the customer actually provides their name/phone/address to finalize the order.)`;

  const contents = [];
  if (Array.isArray(history)) {
    const recent = history.slice(-12);
    for (const turn of recent) {
      if (turn && (turn.role === 'user' || turn.role === 'model') && turn.text) {
        contents.push({
          role: turn.role,
          parts: [{ text: String(turn.text) }]
        });
      }
    }
  }

  const userParts = [];
  if (customer_message && customer_message.trim()) {
    userParts.push({ text: customer_message.trim() });
  } else {
    userParts.push({
      text: 'Customer sent this photo. Identify the product and reply with price and stock.'
    });
  }

  if (image_base64) {
    userParts.push({
      inline_data: {
        mime_type: mime_type || 'image/jpeg',
        data: image_base64
      }
    });
  }

  contents.push({ role: 'user', parts: userParts });

  const { text: rawText, data: geminiData } = await callGeminiFast(
    ['gemini-3.5-flash-lite', 'gemini-3.8-flash'],
    {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents,
      generationConfig: {
        maxOutputTokens: 1024,
        temperature: 0.4
      }
    }
  );

  let rawReply = rawText || (await callOpenRouterFallback(systemPrompt, contents));

  if (!rawReply) {
    const apiErrMsg =
      geminiData?.error?.message ||
      'Server is busy right now. Please try again in a moment.';
    return {
      statusCode: 200,
      reply: `တောင်းပန်ပါတယ်ရှင့်၊ ခဏနေမှ ထပ်မံမေးမြန်းပေးပါနော်။ (${apiErrMsg})`,
      stockUpdated: false
    };
  }

  let stockUpdated = false;

  const orderMatch = rawReply.match(/\[ORDER_CONFIRMED:(\{.*?\})\]/);
  if (orderMatch) {
    try {
      const orderInfo = JSON.parse(orderMatch[1]);
      if (orderInfo.product_id && orderInfo.qty > 0) {
        await supabase.rpc('deduct_product_stock', {
          p_id: orderInfo.product_id,
          qty: parseInt(orderInfo.qty, 10) || 1
        });
        stockUpdated = true;
      }
    } catch (e) {
      console.error('Order tag parse error:', e);
    }
    rawReply = rawReply.replace(/\[ORDER_CONFIRMED:\{.*?\}\]/g, '').trim();
  }

  return { statusCode: 200, reply: rawReply, stockUpdated };
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const result = await generateShopReply(req.body || {});
    if (result.statusCode && result.statusCode !== 200) {
      return res.status(result.statusCode).json({ reply: result.reply });
    }
    return res.status(200).json({
      reply: result.reply,
      stockUpdated: result.stockUpdated
    });
  } catch (err) {
    console.error('reply.js error:', err);
    return res
      .status(err.statusCode || 500)
      .json({ error: err.message || 'Server error' });
  }
}
