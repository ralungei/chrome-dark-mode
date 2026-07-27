/*
 * Nocturne — service worker.
 *
 * Deliberadamente mínimo. Antes registraba dinámicamente la hoja de estilos con
 * chrome.scripting, pero eso hacía que el efecto dependiera de que el worker
 * estuviera vivo y hubiera llegado a registrarla: cuando no era así, el content
 * script marcaba la página como oscurecida pero no existía el CSS que lo
 * aplicaba, y no pasaba nada. Ahora la hoja la inyecta el propio content
 * script, que siempre se ejecuta, y aquí solo queda el atajo y el distintivo.
 */

const CONFIG_POR_DEFECTO = {
  activado: true,
  brillo: 100,
  contraste: 80,
  calidez: 0,
  luzMedios: 88,
  sitios: {},
  cache: {}
};

async function leerConfig() {
  const guardado = await chrome.storage.local.get(null);
  return { ...CONFIG_POR_DEFECTO, ...guardado };
}

function hostDeUrl(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** Reinyecta los content scripts en las pestañas ya abiertas. */
async function inyectarEnPestanasAbiertas() {
  const pestanas = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
  const resultados = await Promise.allSettled(
    pestanas.map((pestana) =>
      chrome.scripting.executeScript({
        target: { tabId: pestana.id, allFrames: true },
        files: ['src/estilos.js', 'src/color.js', 'src/content.js']
      })
    )
  );
  const fallos = resultados.filter((r) => r.status === 'rejected').length;
  if (fallos) console.warn(`[Nocturne] ${fallos}/${pestanas.length} pestañas sin reinyectar`);
}

/*
 * Cuando se recarga la extensión, las pestañas abiertas se quedan con la
 * instancia anterior del content script, ya con su contexto invalidado, y por
 * eso había que refrescarlas a mano.
 *
 * Hacerlo solo desde onInstalled no basta: ese evento no se dispara de forma
 * fiable al pulsar «recargar» en una extensión sin empaquetar. Lo que sí ocurre
 * siempre es que el service worker arranca de cero, así que lo colgamos de ahí.
 *
 * chrome.storage.session se vacía justo cuando la extensión se recarga o
 * actualiza, o sea que sirve de marca perfecta: reinyectamos una vez por vida
 * de la extensión, y no cada vez que el worker se despierta por un evento.
 */
async function asegurarInyeccion() {
  try {
    const { yaInyectado } = await chrome.storage.session.get('yaInyectado');
    if (yaInyectado) return;
    await chrome.storage.session.set({ yaInyectado: true });

    /*
     * Las decisiones cacheadas las tomaron las heurísticas de la versión
     * anterior. Arrastrarlas deja sitios sin oscurecer para siempre por un
     * análisis viejo, así que al cambiar de versión se empieza de cero. Las
     * reglas por sitio, que son elección del usuario, se respetan.
     *
     * Va aquí y no en onInstalled porque ese evento no se dispara de forma
     * fiable al recargar una extensión sin empaquetar.
     */
    const version = chrome.runtime.getManifest().version;
    const { versionVista } = await chrome.storage.local.get('versionVista');
    if (versionVista !== version) {
      /*
       * Los ajustes visuales vuelven a su valor por defecto al actualizar.
       *
       * onInstalled solo rellena las claves que faltan, así que quien instaló
       * una versión antigua se quedaba con los valores de entonces para
       * siempre: cuando el contraste por defecto pasó de 100 a 80 —lo que
       * convierte el negro puro en #191919— los que ya la tenían instalada
       * siguieron viendo negro absoluto y nunca llegaron a ver el cambio.
       *
       * Las reglas por sitio no se tocan: esas son decisión del usuario.
       */
      await chrome.storage.local.set({
        versionVista: version,
        cache: {},
        brillo: CONFIG_POR_DEFECTO.brillo,
        contraste: CONFIG_POR_DEFECTO.contraste,
        calidez: CONFIG_POR_DEFECTO.calidez,
        luzMedios: CONFIG_POR_DEFECTO.luzMedios
      });
    }

    await inyectarEnPestanasAbiertas();
  } catch (error) {
    console.warn('[Nocturne] no se pudo reinyectar en las pestañas abiertas:', error);
  }
}

async function actualizarDistintivo(tabId, host) {
  const config = await leerConfig();
  let texto = '';
  let color = '#3f4652';

  if (!config.activado) {
    texto = 'off';
  } else if (config.sitios?.[host] === 'nunca') {
    texto = 'off';
  }

  await chrome.action.setBadgeText({ tabId, text: texto }).catch(() => {});
  await chrome.action.setBadgeBackgroundColor({ tabId, color }).catch(() => {});
}

// -----------------------------------------------------------------------------

chrome.runtime.onInstalled.addListener(async () => {
  const actual = await chrome.storage.local.get(null);
  const faltantes = {};
  for (const [clave, valor] of Object.entries(CONFIG_POR_DEFECTO)) {
    if (!(clave in actual)) faltantes[clave] = valor;
  }
  if (Object.keys(faltantes).length) await chrome.storage.local.set(faltantes);
  /* La invalidación de la caché por cambio de versión vive en
     asegurarInyeccion(), que sí se ejecuta siempre. */
});

/* Al arrancar el worker: tras recargar la extensión, esto es lo que devuelve
   la vida a las pestañas que ya estaban abiertas. */
asegurarInyeccion();

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  const pestana = await chrome.tabs.get(tabId).catch(() => null);
  if (pestana) actualizarDistintivo(tabId, hostDeUrl(pestana.url));
});

chrome.tabs.onUpdated.addListener((tabId, cambios, pestana) => {
  if (cambios.status === 'loading' && pestana.url) {
    actualizarDistintivo(tabId, hostDeUrl(pestana.url));
  }
});

/* Alt+Shift+D: omite o restaura el modo oscuro en el sitio actual. */
chrome.commands.onCommand.addListener(async (comando) => {
  if (comando !== 'alternar-sitio') return;

  const [pestana] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!pestana?.url) return;

  const host = hostDeUrl(pestana.url);
  if (!host) return;

  const config = await leerConfig();
  const sitios = { ...(config.sitios || {}) };

  if (sitios[host] === 'nunca') delete sitios[host];
  else sitios[host] = 'nunca';

  /* Los content scripts escuchan storage.onChanged; no hace falta avisarles. */
  await chrome.storage.local.set({ sitios });
  actualizarDistintivo(pestana.id, host);
});

chrome.runtime.onMessage.addListener((mensaje, emisor) => {
  if (mensaje?.tipo === 'nocturne:estado-pagina' && emisor.tab?.id) {
    actualizarDistintivo(emisor.tab.id, hostDeUrl(emisor.tab.url));
  }
  return false;
});
