/* Discord Cloud Web — optional Share Worker (Cloudflare Workers, free tier).
 *
 * Why: Discord attachment links expire after ~24h, and refreshing them needs
 * the bot token — which must never sit in a public web page. This tiny worker
 * holds the token as a secret and only hands out fresh links for messages in
 * YOUR storage channel, so share links can live forever.
 *
 * Deploy:
 *   1. dash.cloudflare.com -> Workers & Pages -> Create -> Worker, paste this file.
 *   2. Settings -> Variables and Secrets:
 *        BOT_TOKEN  (secret) = your Discord bot token
 *        CHANNEL_ID (text)   = your storage channel id
 *   3. Copy the worker URL into Discord Cloud Web -> Settings -> Share Worker.
 *
 * The file itself is still end-to-end encrypted: the decryption key travels
 * in the share link fragment (#...) and never reaches this worker.
 */

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};

function json(body, status) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: Object.assign({ 'Content-Type': 'application/json' }, CORS)
  });
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const url = new URL(request.url);

    if (url.pathname === '/' ) {
      return json({ ok: true, service: 'discord-cloud-web share worker' });
    }
    if (url.pathname !== '/urls' || request.method !== 'POST') {
      return json({ error: 'not found' }, 404);
    }
    if (!env.BOT_TOKEN || !env.CHANNEL_ID) {
      return json({ error: 'worker is missing BOT_TOKEN / CHANNEL_ID' }, 500);
    }

    let body;
    try { body = await request.json(); }
    catch (e) { return json({ error: 'bad json' }, 400); }

    // Only ever serve the owner's storage channel.
    if (String(body.channel) !== String(env.CHANNEL_ID)) {
      return json({ error: 'channel not allowed' }, 403);
    }
    const messages = Array.isArray(body.messages) ? body.messages.slice(0, 500) : [];
    if (!messages.length) return json({ error: 'no messages' }, 400);

    const urls = [];
    for (const id of messages) {
      if (!/^\d{5,25}$/.test(String(id))) return json({ error: 'bad message id' }, 400);
      const res = await fetch(
        'https://discord.com/api/v10/channels/' + env.CHANNEL_ID + '/messages/' + id,
        { headers: { Authorization: 'Bot ' + env.BOT_TOKEN } });
      if (!res.ok) return json({ error: 'discord ' + res.status }, 502);
      const msg = await res.json();
      const att = msg.attachments && msg.attachments[0];
      if (!att) return json({ error: 'message has no attachment' }, 502);
      urls.push(att.url);
    }
    return json({ urls });
  }
};
