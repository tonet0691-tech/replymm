import { createClient } from '@supabase/supabase-js';
import { generateShopReply } from './reply.js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

const seenMessageIds = new Set();

function markSeen(mid) {
  if (!mid) return false;
  if (seenMessageIds.has(mid)) return true;
  seenMessageIds.add(mid);
  if (seenMessageIds.size > 500) {
    const first = seenMessageIds.values().next().value;
    seenMessageIds.delete(first);
  }
  return false;
}

async function sendSenderAction(recipientId, senderAction) {
  if (!process.env.FB_PAGE_ACCESS_TOKEN || !recipientId) return;
  try {
    await fetch(
      `https://graph.facebook.com/v21.0/me/messages?access_token=${process.env.FB_PAGE_ACCESS_TOKEN}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipient: { id: recipientId },
          sender_action: senderAction
        })
      }
    );
  } catch (e) {
    console.error('Sender action error:', e);
  }
}

async function urlToBase64(url) {
  const res = await fetch(url);
  if (!res.ok) return null;
  const contentType = res.headers.get('content-type') || 'image/jpeg';
  const arrayBuf = await res.arrayBuffer();
  const base64 = Buffer.from(arrayBuf).toString('base64');
  return { base64, mimeType: contentType.split(';')[0] };
}

async function getRecentHistory(shopId, senderId) {
  const { data, error } = await supabase
    .from('chat_messages')
    .select('role, content')
    .eq('shop_id', String(shopId))
    .eq('sender_id', String(senderId))
    .order('id', { ascending: false })
    .limit(10);

  if (error) {
    console.error('getRecentHistory error:', error.message);
    return [];
  }

  if (!Array.isArray(data)) return [];

  return data.reverse().map((row) => ({
    role: row.role === 'assistant' || row.role === 'model' ? 'model' : 'user',
    text: String(row.content || '')
  }));
}

async function saveChatTurn(shopId, senderId, role, content) {
  const clean = String(content || '').trim();
  if (!clean) return;

  const { error } = await supabase.from('chat_messages').insert({
    shop_id: String(shopId),
    sender_id: String(senderId),
    role: role === 'model' ? 'model' : 'user',
    content: clean
  });

  if (error) {
    console.error('saveChatTurn error:', error.message);
  }
}

export default async function handler(req, res) {
  if (req.method === 'GET') {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode === 'subscribe' && token === process.env.META_VERIFY_TOKEN) {
      return res.status(200).send(challenge);
    }
    return res.status(403).send('Forbidden');
  }

  if (req.method === 'POST') {
    const body = req.body;
    if (body?.object !== 'page') {
      return res.status(404).send('Not found');
    }

    for (const entry of body.entry || []) {
      const pageId = String(entry.id || '');

      let shop = null;
      if (pageId) {
        const { data } = await supabase
          .from('shops')
          .select('id')
          .eq('fb_page_id', pageId)
          .maybeSingle();
        shop = data;
      }

      if (!shop) {
        const { data: fallbackShop } = await supabase
          .from('shops')
          .select('id')
          .limit(1)
          .maybeSingle();
        shop = fallbackShop;
      }

      for (const event of entry.messaging || []) {
        const senderId = event.sender?.id;
        const mid = event.message?.mid;
        const text = event.message?.text || '';
        const imageUrl =
          event.message?.attachments?.[0]?.payload?.url || null;

        if (!senderId || (!text && !imageUrl)) continue;
        if (event.message?.is_echo) continue;
        if (markSeen(mid)) continue;
        if (!shop?.id) continue;

        try {
          await sendSenderAction(senderId, 'typing_on');

          const [history, img] = await Promise.all([
            getRecentHistory(shop.id, senderId),
            imageUrl ? urlToBase64(imageUrl) : Promise.resolve(null)
          ]);

          const image_base64 = img?.base64 || null;
          const mime_type = img?.mimeType || null;
          const userLogText = text || '[Customer sent an image]';

          const replyResult = await generateShopReply({
            shop_id: shop.id,
            customer_message: text,
            image_base64,
            mime_type,
            history
          });

          const replyText = (replyResult?.reply || '').trim();

          await sendSenderAction(senderId, 'typing_off');

          await saveChatTurn(shop.id, senderId, 'user', userLogText);
          if (replyText) {
            await saveChatTurn(shop.id, senderId, 'model', replyText);
          }

          if (replyText && process.env.FB_PAGE_ACCESS_TOKEN) {
            await fetch(
              `https://graph.facebook.com/v21.0/me/messages?access_token=${process.env.FB_PAGE_ACCESS_TOKEN}`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  recipient: { id: senderId },
                  message: { text: replyText }
                })
              }
            );
          }
        } catch (err) {
          await sendSenderAction(senderId, 'typing_off');
          console.error('Webhook error:', err);
        }
      }
    }

    return res.status(200).send('EVENT_RECEIVED');
  }

  return res.status(405).send('Method not allowed');
}
