// Actualiza los XPath de los flujos ya guardados que se crearon con una plantilla antigua.
// Solo cambia variables cuyo valor sigue siendo exactamente el de la plantilla vieja: si el usuario
// lo ajustó a mano, se respeta.
const anyText = (...words) => `//*[${words.flatMap((w) => [`@text="${w}"`, `@content-desc="${w}"`]).join(' or ')}]`;

// [valor antiguo, valor nuevo]
export const XPATH_UPGRADES = [
  [anyText('Buscar', 'Search'), anyText('Buscar', 'Search', 'Búsqueda')],
  [anyText('Vídeos', 'Videos'), anyText('Vídeos', 'Videos', 'Vídeo', 'Video')],
  [anyText('Buscar y explorar', 'Search and explore', 'Buscar', 'Search'), anyText('Buscar y explorar', 'Search and explore', 'Buscar', 'Search', 'Explorar', 'Explore')],
  [anyText('Reels', 'Vídeos', 'Videos'), anyText('Reels', 'Vídeos', 'Videos', 'Video')],
  [anyText('Publicar', 'Post'), anyText('Publicar', 'Post', 'Publicar ahora', 'Post now')],
];

/** Devuelve true si cambió algo en la lista de flujos. */
export function upgradeWorkflows(list) {
  const map = new Map(XPATH_UPGRADES);
  let changed = false;
  for (const wf of list || []) {
    const data = wf?.graph?.drawflow?.Home?.data || {};
    for (const n of Object.values(data)) {
      if (n?.name !== 'set_var' || !map.has(n.data?.value)) continue;
      n.data.value = map.get(n.data.value);
      changed = true;
    }
  }
  return changed;
}
