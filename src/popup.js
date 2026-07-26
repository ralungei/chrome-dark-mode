/* Nocturne — popup. Un botón grande y un enlace para omitir el sitio actual. */

const CONFIG_POR_DEFECTO = {
  activado: true,
  brillo: 100,
  contraste: 80,
  calidez: 0,
  luzMedios: 88,
  sitios: {},
  cache: {}
};

const $interruptor = document.getElementById('interruptor');
const $texto = document.getElementById('texto');
const $omitir = document.getElementById('omitir');

let config = { ...CONFIG_POR_DEFECTO };
let pestana = null;
let host = '';

function hostDeUrl(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/*
 * Basta con escribir en el almacenamiento: cada content script escucha
 * chrome.storage.onChanged, así que el cambio llega a todas las pestañas y
 * frames a la vez. Mandar el mensaje solo alcanzaba a la pestaña activa, y las
 * demás se quedaban sin enterar hasta que se refrescaban.
 */
async function guardar(cambios) {
  config = { ...config, ...cambios };
  await chrome.storage.local.set(cambios);
}

function omitido() {
  return config.sitios?.[host] === 'nunca';
}

/* Los textos vienen de _locales, así que la interfaz sale en el idioma del
   navegador sin tocar nada más. */
const t = (clave, ...sustituciones) => chrome.i18n.getMessage(clave, sustituciones);

function pintar() {
  const encendido = config.activado && !omitido();

  $interruptor.setAttribute('aria-pressed', String(encendido));
  $texto.textContent = !config.activado ? t('estadoDesactivado')
    : omitido() ? t('estadoOmitido')
    : t('estadoActivado');

  $omitir.hidden = !host || !config.activado;
  $omitir.textContent = omitido() ? t('restaurarSitio', host) : t('omitirSitio', host);
}

$interruptor.addEventListener('click', async () => {
  /* Si el sitio estaba omitido, el botón lo restaura en vez de apagar todo:
     es lo que espera quien lo pulsa viendo "Omitido aquí". */
  if (config.activado && omitido()) {
    const sitios = { ...config.sitios };
    delete sitios[host];
    await guardar({ sitios });
  } else {
    await guardar({ activado: !config.activado });
  }
  pintar();
});

$omitir.addEventListener('click', async () => {
  if (!host) return;
  const sitios = { ...(config.sitios || {}) };
  if (omitido()) delete sitios[host];
  else sitios[host] = 'nunca';
  await guardar({ sitios });
  pintar();
});

async function iniciar() {
  config = { ...CONFIG_POR_DEFECTO, ...(await chrome.storage.local.get(null)) };
  [pestana] = await chrome.tabs.query({ active: true, currentWindow: true });
  host = hostDeUrl(pestana?.url);
  pintar();
}

iniciar();
