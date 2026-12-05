export default async function handler(req, res) {
  if (req.method === "GET") {
    const mode = req.query["hub.mode"];
    const token = req.query["hub.verify_token"];
    const challenge = req.query["hub.challenge"];

    if (mode === "subscribe" && token === process.env.META_VERIFY_TOKEN) {
      return res.status(200).send(challenge);
    }
    return res.status(403).send("Forbidden");
  }

  if (req.method === "POST") {
    const body = req.body;
    if (body?.object !== "page") {
      return res.status(404).send("Not found");
    }

    const baseUrl = `https://${req.headers.host}`;

    for (const entry of body.entry || []) {
      for (const event of entry.messaging || []) {
        const senderId = event.sender?.id;
        const text = event.message?.text || "";
        const imageUrl = event.message?.attachments?.[0]?.payload?.url || null;

        if (!senderId || (!text && !imageUrl)) continue;
        if (event.message?.is_echo) continue;

        try {
          const replyRes = await fetch(`${baseUrl}/api/reply`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              senderId,
              message: text,
              imageUrl
            })
          });

          const replyData = await replyRes.json();
          const replyText = replyData.reply || replyData.message || "";

          if (replyText && process.env.FB_PAGE_ACCESS_TOKEN) {
            await fetch(
              `https://graph.facebook.com/v21.0/me/messages?access_token=${process.env.FB_PAGE_ACCESS_TOKEN}`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  recipient: { id: senderId },
                  message: { text: replyText }
                })
              }
            );
          }
        } catch (err) {
          console.error("Webhook error:", err);
        }
      }
    }

    return res.status(200).send("EVENT_RECEIVED");
  }

  return res.status(405).send("Method not allowed");
}
