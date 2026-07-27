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
const $estado = document.getElementById('estado');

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

/**
 * Qué le ha pasado a ESTA página. Sin esta línea, una web que ya es oscura
 * —y que por tanto no hay que tocar— se ve exactamente igual que la extensión
 * estropeada: el botón dice «Activado» y la página no cambia.
 *
 * `estadoPagina` es lo que responde el content script; null si no se le pudo
 * preguntar (páginas internas de Chrome, la Web Store, el visor de PDF).
 */
function pintar(estadoPagina) {
  const encendido = config.activado && !omitido();

  $interruptor.setAttribute('aria-pressed', String(encendido));
  $texto.textContent = !config.activado ? t('estadoDesactivado')
    : omitido() ? t('estadoOmitido')
    : t('estadoActivado');

  $omitir.hidden = !host || !config.activado;
  $omitir.textContent = omitido() ? t('restaurarSitio', host) : t('omitirSitio', host);

  if (!config.activado) {
    $estado.textContent = t('estadoDesactivadoDetalle');
  } else if (omitido()) {
    $estado.textContent = t('estadoOmitidoDetalle');
  } else if (estadoPagina === undefined) {
    $estado.textContent = t('estadoAnalizando');
  } else if (!estadoPagina) {
    $estado.textContent = t('estadoSinAcceso');
  } else if (estadoPagina.encendido) {
    $estado.textContent = t('estadoOscurecida');
  } else {
    /* Apagada teniendo la extensión activa solo puede ser una cosa: el análisis
       ha visto que la página ya era oscura de por sí. */
    $estado.textContent = t('estadoYaOscura');
  }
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
  pintar(await consultarPagina());
});

$omitir.addEventListener('click', async () => {
  if (!host) return;
  const sitios = { ...(config.sitios || {}) };
  if (omitido()) delete sitios[host];
  else sitios[host] = 'nunca';
  await guardar({ sitios });
  pintar(await consultarPagina());
});

/** Pregunta al content script qué ha hecho con esta página. */
async function consultarPagina() {
  if (!pestana?.id) return null;
  /* frameId 0: solo el documento principal, no los iframes de anuncios. */
  return chrome.tabs
    .sendMessage(pestana.id, { tipo: 'nocturne:consultar' }, { frameId: 0 })
    .catch(() => null);
}

async function iniciar() {
  config = { ...CONFIG_POR_DEFECTO, ...(await chrome.storage.local.get(null)) };
  [pestana] = await chrome.tabs.query({ active: true, currentWindow: true });
  host = hostDeUrl(pestana?.url);
  pintar(undefined);
  pintar(await consultarPagina());
}

iniciar();
