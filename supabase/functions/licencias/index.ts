// Función de Supabase que reenvía las peticiones de licencia al servidor nuevo (Vercel + Neon).
// Solo la usan las versiones de la app anteriores al cambio, que tenían esta dirección dentro:
// así siguen activando y validando con los mismos datos que el panel, sin tocar la base de Supabase.
const DESTINO = 'https://nexus-farmer-licencias.vercel.app/api/licencias';

Deno.serve(async (req) => {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Usa POST' }), { status: 405, headers: { 'content-type': 'application/json' } });
  }
  try {
    const res = await fetch(DESTINO, { method: 'POST', headers: { 'content-type': 'application/json' }, body: await req.text() });
    return new Response(await res.text(), { status: res.status, headers: { 'content-type': 'application/json' } });
  } catch (e) {
    console.error(e);
    return new Response(JSON.stringify({ error: 'No se pudo contactar con el servidor de licencias', code: 'server' }),
      { status: 502, headers: { 'content-type': 'application/json' } });
  }
});
