/*
 * Pruebas de regresión del ciclo de vida de src/content.js.
 *
 * Monta un DOM mínimo, ejecuta el content script de verdad y comprueba el
 * resultado del arranque. Cubre dos fallos concretos que conviene no repetir:
 *
 *   1. activar() se llama por primera vez en document_start, cuando todavía no
 *      existe <body>, así que ni el escaneo de zonas oscuras ni el
 *      MutationObserver podían arrancar. Y si el análisis posterior CONFIRMABA
 *      el estado que ya había, activar() no se volvía a llamar: las zonas
 *      oscuras no se marcaban nunca en una carga normal.
 *
 *   2. La primera visita a un sitio trae banner de consentimiento, casi siempre
 *      con un velo oscuro que cubre todo el viewport. Los puntos de muestreo
 *      caían sobre ese velo, la página se juzgaba oscura y no se aplicaba nada.
 *      A la segunda visita el banner ya no sale y funciona: exactamente el
 *      síntoma de «la primera vez que entro no se aplica».
 *
 *     node tools/test_ciclo.js
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const RAIZ_PROYECTO = path.resolve(__dirname, '..');
const FUENTES = ['src/estilos.js', 'src/color.js', 'src/content.js']
  .map((f) => fs.readFileSync(path.join(RAIZ_PROYECTO, f), 'utf8'));

// --- DOM mínimo --------------------------------------------------------------

function crearElemento(tag, opciones = {}) {
  const clases = new Set();
  const atributos = {};
  const el = {
    tagName: opciones.svg ? tag : tag.toUpperCase(),
    namespaceURI: opciones.svg ? 'http://www.w3.org/2000/svg' : 'http://www.w3.org/1999/xhtml',
    querySelector: () => (opciones.conGradiente ? {} : null),
    childNodes: [],
    hijos: [],
    parentElement: null,
    textContent: opciones.textContent || '',
    _estilo: {
      backgroundColor: 'rgba(0, 0, 0, 0)',
      backgroundImage: 'none',
      color: 'rgb(0, 0, 0)',
      position: 'static',
      ...opciones.estilo
    },
    style: { setProperty() {} },
    classList: {
      add: (c) => clases.add(c),
      remove: (...cs) => cs.forEach((c) => clases.delete(c)),
      contains: (c) => clases.has(c)
    },
    get clases() { return [...clases]; },
    setAttribute: (k, v) => { atributos[k] = v; },
    getAttribute: (k) => (k in atributos ? atributos[k] : null),
    getBoundingClientRect: () => ({
      width: opciones.w ?? 200, height: opciones.h ?? 100,
      top: 0, bottom: opciones.h ?? 100
    }),
    appendChild(hijo) { el.hijos.push(hijo); hijo.parentElement = el; return hijo; },
    querySelectorAll: () => [],
    remove() {}
  };
  return el;
}

const ANCHO = 1280;
const ALTO = 800;

/**
 * Prepara un escenario completo y ejecuta el content script real sobre él.
 * `conVelo` añade el velo oscuro semitransparente de un banner de cookies,
 * fijo y cubriendo todo el viewport, como hacen Didomi y compañía.
 */
function montarEscenario({ conVelo = false, bodyOscuro = false,
                          comoIframe = null, colorTexto = null,
                          todoImagenDeFondo = false } = {}) {
  const raiz = crearElemento('html');
  const body = crearElemento('body', bodyOscuro
    ? { estilo: { backgroundColor: 'rgb(16, 18, 22)' } } : {});
  body.parentElement = raiz;

  const cabecera = crearElemento('div', {
    estilo: { backgroundColor: 'rgb(33, 42, 52)' }, w: 1200, h: 60
  });
  cabecera.parentElement = body;

  const articulo = crearElemento('article', {
    estilo: { backgroundColor: 'rgb(255, 255, 255)' }, w: 800, h: 600
  });
  articulo.parentElement = body;

  /* Reproduce el banner real de Didomi visto en xataka.com: un backdrop fijo
     que cubre todo el viewport, con el cuadro del diálogo opaco por encima. */
  const velo = crearElemento('div', {
    estilo: { backgroundColor: 'rgba(0, 0, 0, 0.7)', position: 'fixed' },
    w: ANCHO, h: ALTO
  });
  velo.parentElement = body;

  const cuadroModal = crearElemento('div', {
    estilo: { backgroundColor: 'rgb(28, 30, 34)', position: 'relative' },
    w: 600, h: 400
  });
  cuadroModal.parentElement = velo;

  /* Ilustración SVG a color: debe tratarse como medio, no como texto. */
  const ilustracion = crearElemento('svg', { svg: true, conGradiente: true, w: 600, h: 260 });
  ilustracion.parentElement = articulo;

  /* Icono SVG monocromo: debe invertirse con el texto, o queda negro sobre negro. */
  const icono = crearElemento('svg', { svg: true, w: 16, h: 16 });
  icono.parentElement = articulo;

  const todos = conVelo
    ? [body, cabecera, articulo, velo, cuadroModal, ilustracion, icono]
    : [body, cabecera, articulo, ilustracion, icono];
  body.querySelectorAll = () => todos.filter((e) => e !== body);

  let alCargarDom = null;
  let readyState = 'loading';
  let bodyDisponible = false;
  let observadorConectado = false;
  let fotogramas = 0;
  const observadores = [];
  /* Lo que devuelve elementsFromPoint; una SPA arranca sin nada pintado. */
  let pilaEnPunto = null;

  const document_ = {
    get readyState() { return readyState; },
    get body() { return bodyDisponible ? body : null; },
    documentElement: raiz,
    head: null,
    styleSheets: [],
    createElement: (tag) => {
      const el = crearElemento(tag);
      if (tag === 'canvas') el.getContext = () => null;
      return el;
    },
    getElementById: () => null,
    querySelectorAll: () => todos,
    /* La pila va de arriba abajo, y el cuadro del diálogo llega ANTES que su
       propio velo: si se compusiera desde el principio, ese cuadro opaco y
       oscuro decidiría por toda la página. */
    elementsFromPoint: () => {
      if (todoImagenDeFondo) return [crearElemento('div', {
        estilo: { backgroundImage: 'url("poster.jpg")' }, w: ANCHO, h: ALTO
      })];
      return pilaEnPunto ?? (conVelo ? [cuadroModal, velo, articulo] : [articulo]);
    },
    createTreeWalker: () => {
      /* Simula unos cuantos nodos de texto del color pedido. */
      if (!colorTexto) return { currentNode: null, nextNode: () => false };
      let quedan = 12;
      const padre = crearElemento('p', { estilo: { color: colorTexto }, w: 600, h: 20 });
      const nodo = { nodeValue: 'texto de ejemplo con longitud suficiente', parentElement: padre };
      return {
        currentNode: null,
        nextNode() { if (!quedan--) return false; this.currentNode = nodo; return true; }
      };
    },
    addEventListener: (evento, cb) => { if (evento === 'DOMContentLoaded') alCargarDom = cb; },
    removeEventListener: () => {}
  };

  const almacen = {};
  const contexto = vm.createContext({
    console,
    document: document_,
    chrome: {
      storage: {
        local: {
          get: async () => ({ ...almacen }),
          set: async (v) => Object.assign(almacen, v)
        },
        onChanged: { addListener() {}, removeListener() {} }
      },
      runtime: {
        onMessage: { addListener() {}, removeListener() {} },
        sendMessage: async () => {}
      }
    },
    location: { hostname: 'ejemplo.com' },
    getComputedStyle: (el) => el._estilo,
    MutationObserver: class {
      constructor(cb) { this._cb = cb; observadores.push(this); }
      observe() { observadorConectado = true; }
      disconnect() { observadorConectado = false; }
    },
    /* rAF asíncrono de verdad: con la versión síncrona el bucle de carga se
       llamaba a sí mismo sin ceder y reventaba la pila. */
    requestAnimationFrame: (cb) => { fotogramas++; return setTimeout(cb, 1); },
    cancelAnimationFrame: (id) => clearTimeout(id),
    performance: { now: () => Date.now() },
    setTimeout, clearTimeout,
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    Node: { TEXT_NODE: 3 },
    CSSRule: { MEDIA_RULE: 4 },
    addEventListener: () => {},
    removeEventListener: () => {},
    innerWidth: comoIframe ? comoIframe.w : ANCHO,
    innerHeight: comoIframe ? comoIframe.h : ALTO
  });
  contexto.window = contexto;
  contexto.globalThis = contexto;
  /* window === window.top solo en el documento principal. */
  contexto.top = comoIframe ? { esOtroFrame: true } : contexto;

  for (const fuente of FUENTES) vm.runInContext(fuente, contexto);

  return {
    raiz, cabecera, articulo, ilustracion, icono, almacen,
    get observadorConectado() { return observadorConectado; },
    get fotogramas() { return fotogramas; },
    marcarCargada() { readyState = 'complete'; },
    /* Simula una SPA: el documento existe pero React aún no ha pintado nada,
       así que no hay ningún fondo que medir. */
    vaciarPintado() { pilaEnPunto = []; },
    /* Un reproductor de vídeo muta sin parar: barra de progreso, tiempo… */
    async mutarSinParar(ms) {
      pilaEnPunto = [crearElemento('div', {
        estilo: { backgroundColor: 'rgb(16, 18, 22)' }, w: ANCHO, h: ALTO
      })];
      const fin = Date.now() + ms;
      while (Date.now() < fin) {
        for (const o of observadores) o._cb([{ addedNodes: [articulo] }]);
        await new Promise((r) => setTimeout(r, 80));
      }
    },
    /* Y ahora la app monta y pinta su fondo oscuro. */
    async pintarContenidoOscuro() {
      pilaEnPunto = [crearElemento('div', {
        estilo: { backgroundColor: 'rgb(16, 18, 22)' }, w: ANCHO, h: ALTO
      })];
      for (const o of observadores) o._cb([{ addedNodes: [articulo] }]);
      await new Promise((r) => setTimeout(r, 1400));
    },
    /* El parser ya ha creado <body> pero DOMContentLoaded aún no ha llegado:
       en amazon.es esa ventana dura ~450 ms. */
    async aparecerBody() {
      /* Primero dejamos que iniciar() termine SIN body, que es lo que pasa de
         verdad: la config se resuelve en unos ms y el parser todavía no ha
         llegado al <body>. Si el body apareciera antes, asegurarEfectos() lo
         encontraría y el escenario dejaría de reproducir el problema. */
      await new Promise((r) => setTimeout(r, 15));
      bodyDisponible = true;
      await new Promise((r) => setTimeout(r, 40));
    },
    async cargarDom() {
      bodyDisponible = true;
      readyState = 'interactive';
      if (alCargarDom) alCargarDom();
      await new Promise((r) => setTimeout(r, 30));
    }
  };
}

// --- Comprobaciones ----------------------------------------------------------

const fallos = [];
let ok = 0;
const comprobar = (descripcion, condicion) => {
  if (condicion) ok++;
  else fallos.push(descripcion);
};

(async () => {
  // Caso 1: carga normal de una página clara con cabecera oscura.
  const normal = montarEscenario();
  /* En document_start todavía no hay atributo, y así debe ser: el CSS oscurece
     de forma optimista con html:not([data-nocturne]) mientras se decide. */
  comprobar('en document_start no hay atributo aún (lo cubre el CSS optimista)',
    normal.raiz.getAttribute('data-nocturne') === null);

  /* LA COMPROBACIÓN QUE FALTABA: no basta con que las zonas oscuras acaben
     marcadas, tienen que estarlo ANTES de DOMContentLoaded. Si no, se ven
     claras durante toda la carga. */
  await normal.aparecerBody();
  comprobar('REGRESIÓN: la cabecera oscura se marca ANTES de DOMContentLoaded',
    normal.cabecera.clases.includes('nocturne-original'));

  await normal.cargarDom();

  comprobar('la página clara queda encendida',
    normal.raiz.getAttribute('data-nocturne') === 'on');
  comprobar('REGRESIÓN: la cabecera oscura queda marcada como .nocturne-original',
    normal.cabecera.clases.includes('nocturne-original'));
  comprobar('el contenido claro NO se marca',
    !normal.articulo.clases.includes('nocturne-original'));
  comprobar('el observador de mutaciones queda conectado',
    normal.observadorConectado);
  comprobar('REGRESIÓN: una ilustración SVG a color se preserva como medio',
    normal.ilustracion.clases.includes('nocturne-medio'));
  comprobar('un icono SVG pequeño NO se preserva (debe seguir al texto)',
    !normal.icono.clases.includes('nocturne-medio'));

  /* El bucle de carga mira en cada fotograma; si no parase al acabar la página,
     seguiría gastando un hueco de CPU indefinidamente. */
  normal.marcarCargada();
  await new Promise((r) => setTimeout(r, 60));
  const fotogramasTrasCargar = normal.fotogramas;
  await new Promise((r) => setTimeout(r, 80));
  comprobar('REGRESIÓN: el bucle por fotograma se detiene al cargar la página',
    normal.fotogramas === fotogramasTrasCargar);

  // Caso 2: primera visita, con el velo del banner de consentimiento tapando todo.
  const conBanner = montarEscenario({ conVelo: true });
  await conBanner.cargarDom();

  comprobar('REGRESIÓN: el velo del banner de cookies no debe apagar la página',
    conBanner.raiz.getAttribute('data-nocturne') === 'on');
  comprobar('el velo no debe cachear la página como oscura',
    conBanner.almacen.cache?.['ejemplo.com']?.clara !== false);

  // Caso 3: SPA. Al analizar no hay nada pintado, y el contenido llega después.
  const spa = montarEscenario();
  spa.vaciarPintado();
  await spa.cargarDom();
  comprobar('sin nada pintado, la SPA se juzga clara (documento en blanco)',
    spa.raiz.getAttribute('data-nocturne') === 'on');

  /* Pero si el <body> YA declara fondo oscuro —lo normal en una SPA con tema
     oscuro—, hay que detectarlo sin esperar a que monte nada. */
  const spaDeclarada = montarEscenario({ bodyOscuro: true });
  spaDeclarada.vaciarPintado();
  await spaDeclarada.cargarDom();
  comprobar('REGRESIÓN: se respeta el fondo oscuro declarado en <body> aunque no haya nada pintado',
    spaDeclarada.raiz.getAttribute('data-nocturne') === 'off');

  await spa.pintarContenidoOscuro();
  comprobar('REGRESIÓN: al pintar la SPA su fondo oscuro, hay que apagarse',
    spa.raiz.getAttribute('data-nocturne') === 'off');
  comprobar('y no debe quedar cacheada como clara',
    spa.almacen.cache?.['ejemplo.com']?.clara !== true);

  /* Caso Atresplayer: reproductor con hero de imagen. Ningún punto es medible,
     el <body> no declara fondo, pero el texto es blanco: la página es oscura y
     no hay que tocarla. */
  const streaming = montarEscenario({ todoImagenDeFondo: true, colorTexto: 'rgb(240, 240, 240)' });
  await streaming.cargarDom();
  comprobar('REGRESIÓN: fondo no medible + texto claro = página oscura, no tocar',
    streaming.raiz.getAttribute('data-nocturne') === 'off');

  /* Y el simétrico: un blog con foto de portada y texto negro sí es claro. */
  const blog = montarEscenario({ todoImagenDeFondo: true, colorTexto: 'rgb(20, 20, 20)' });
  await blog.cargarDom();
  comprobar('fondo no medible + texto oscuro = página clara, sí oscurecer',
    blog.raiz.getAttribute('data-nocturne') === 'on');

  /* Con mutaciones continuas, un antirrebote sin tope no vencería jamás y el
     reanálisis no llegaría a ejecutarse. */
  const reproductor = montarEscenario();
  reproductor.vaciarPintado();
  await reproductor.cargarDom();
  await reproductor.mutarSinParar(2600);
  comprobar('REGRESIÓN: con mutaciones continuas el reanálisis se ejecuta igual',
    reproductor.raiz.getAttribute('data-nocturne') === 'off');

  // Caso 4: iframes. Los de rastreo no deben montar nada; los de contenido sí.
  const pixelRastreo = montarEscenario({ comoIframe: { w: 1, h: 1 } });
  await pixelRastreo.cargarDom();
  comprobar('un iframe de 1x1 (píxel de rastreo) no monta nada',
    pixelRastreo.raiz.getAttribute('data-nocturne') === null &&
    !pixelRastreo.observadorConectado);

  const iframeContenido = montarEscenario({ comoIframe: { w: 640, h: 480 } });
  await iframeContenido.cargarDom();
  comprobar('un iframe de contenido sí se oscurece',
    iframeContenido.raiz.getAttribute('data-nocturne') === 'on');

  if (fallos.length) {
    console.error(`\n✗ ${fallos.length} fallo(s) de ${ok + fallos.length}:\n`);
    fallos.forEach((f) => console.error(`  · ${f}`));
    process.exit(1);
  }
  console.log(`✓ ${ok} comprobaciones del ciclo de vida correctas`);
})();
