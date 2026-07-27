/*
 * Nocturne — content script.
 *
 * Se ejecuta en document_start, antes de que exista <body>. Su trabajo:
 *   1. Resolver rápido si esta página debe oscurecerse (regla del sitio o caché).
 *   2. Cuando el DOM esté listo, analizar los colores reales y confirmar.
 *   3. Marcar las imágenes de fondo para que el CSS las contra-invierta.
 *   4. Mantener todo al día en páginas dinámicas (SPAs).
 */
(() => {
  'use strict';

  /*
   * Al recargar la extensión, Chrome reinyecta este script en las pestañas
   * abiertas, pero la instancia anterior sigue en el mismo mundo aislado con
   * su contexto ya invalidado: sus llamadas a chrome.* fallan y su observador
   * sigue enganchado. Un simple `if (ya está) return` dejaba mandando a la
   * instancia muerta, y por eso hacía falta refrescar la página a mano.
   *
   * En vez de rendirse, la nueva instancia desmonta a la anterior y toma el
   * relevo.
   */
  window.__nocturneDesmontar?.();

  /*
   * El script corre en todos los frames (all_frames), porque los iframes de
   * contenido hay que oscurecerlos por dentro. Pero muchas páginas llevan
   * además iframes de 0×0 o 1×1 —píxeles de rastreo, sondas de anuncios— y en
   * cada uno se montaría una instancia completa: hoja de estilos, lectura de
   * configuración, bucle por fotograma y observador de mutaciones. Todo para
   * algo que nadie ve.
   *
   * En amazon.es los dos iframes de la página son de este tipo.
   */
  const esFramePrincipal = window === window.top;

  if (!esFramePrincipal) {
    const anchoFrame = window.innerWidth || document.documentElement?.clientWidth || 0;
    const altoFrame = window.innerHeight || document.documentElement?.clientHeight || 0;
    /* Con 0 no decidimos: un iframe puede no tener tamaño aún y crecer luego. */
    if (anchoFrame && altoFrame && (anchoFrame < 50 || altoFrame < 50)) return;
  }

  const RAIZ = document.documentElement;
  const ATRIBUTO = 'data-nocturne';
  /* Imágenes de fondo que hay que devolver a su color, atenuadas. */
  const CLASE_MEDIO = 'nocturne-medio';
  /* Zonas que ya eran oscuras en la web original y no deben invertirse. */
  const CLASE_ORIGINAL = 'nocturne-original';
  const ID_ESTILOS = 'nocturne-estilos';

  /* Por debajo de esta luminancia un fondo ya es oscuro de por sí: invertirlo
     lo volvería claro. Medido sobre webs reales, 0.35 separa bien las barras
     y botones de color de las tarjetas grises que sí conviene invertir. */
  const UMBRAL_ZONA_OSCURA = 0.35;

  /* Elementos que pintan píxeles propios aunque su background-color sea
     transparente. Al muestrear el fondo hay que tratarlos como opacos. */
  const ETIQUETAS_QUE_PINTAN = new Set(['IMG', 'VIDEO', 'CANVAS', 'PICTURE', 'OBJECT', 'EMBED']);

  /*
   * Lo primero de todo y de forma síncrona: estamos en document_start, así que
   * la hoja entra antes del primer pintado y no hay destello blanco. Mientras
   * <html> no tenga el atributo data-nocturne, el CSS oscurece de forma
   * optimista; el análisis lo confirmará o lo revertirá en unos milisegundos.
   */
  function inyectarEstilos() {
    if (document.getElementById(ID_ESTILOS)) return;
    if (!globalThis.NocturneEstilos) return;
    const estilo = document.createElement('style');
    estilo.id = ID_ESTILOS;
    estilo.textContent = globalThis.NocturneEstilos;
    (document.head || RAIZ).appendChild(estilo);
  }

  inyectarEstilos();

  /* Techo del escaneo de background-image, para no penalizar páginas enormes. */
  const MAX_ELEMENTOS_ESCANEO = 4000;
  /* Cuántos nodos de texto muestreamos para estimar el color de la tipografía. */
  const MAX_NODOS_TEXTO = 80;

  /* El contraste por defecto (80) es lo que convierte el blanco en #191919 y
     el negro en #e6e6e6, en vez del par #000/#fff que cansa la vista. */
  const CONFIG_POR_DEFECTO = {
    activado: true,
    brillo: 100,
    contraste: 80,
    calidez: 0,
    luzMedios: 88,
    sitios: {},
    cache: {}
  };

  const sitio = normalizarHost(location.hostname);
  let config = CONFIG_POR_DEFECTO;
  let ultimoAnalisis = null;
  let observador = null;

  // ---------------------------------------------------------------------------
  // Análisis de la página
  // ---------------------------------------------------------------------------

  if (!globalThis.NocturneColor) {
    console.warn('[Nocturne] falta src/color.js; no se analizará esta página.');
    return;
  }
  const { analizarColor, componer, luminancia, decidir, BLANCO } = globalThis.NocturneColor;

  /**
   * Color realmente pintado en un punto del viewport: recorre la pila de
   * elementos de arriba abajo componiendo fondos hasta llegar a uno opaco.
   * Devuelve null si el punto no es medible, para que quien llame lo descarte.
   */
  /**
   * ¿Es una capa que tapa la página entera? Los banners de consentimiento, los
   * modales y los muros de pago ponen un velo fijo sobre todo el viewport, casi
   * siempre oscuro y semitransparente.
   *
   * Ese velo no dice nada sobre si la página de debajo es clara u oscura, pero
   * es justo lo que hay delante la PRIMERA vez que entras en un sitio. Medirlo
   * hacía que la página se juzgara oscura y no se aplicara nada; a la segunda
   * visita, sin banner, funcionaba. De ahí el «la primera vez no se aplica».
   */
  function esVeloSuperpuesto(el, estilo, ancho, alto) {
    const posicion = estilo.position;
    if (posicion !== 'fixed' && posicion !== 'absolute' && posicion !== 'sticky') {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width >= ancho * 0.9 && rect.height >= alto * 0.9;
  }

  function fondoEnPunto(x, y, ancho, alto, estiloDe) {
    const pila = document.elementsFromPoint(x, y);

    /* Pila vacía: no hay nada pintado en ese punto, que es lo que ocurre en una
       SPA antes de que monte su interfaz. Devolver blanco aquí sería inventarse
       un dato y hacía que la página se juzgara clara; devolvemos null para que
       la muestra se descarte y se acabe recurriendo al fondo declarado. */
    if (!pila.length) return null;

    /* Los 20 puntos del muestreo comparten muchos elementos —html, body, los
       contenedores de la maquetación—, así que se reutiliza el estilo ya
       calculado en lugar de volver a pedirlo. */
    const estilos = pila.map(estiloDe);

    /*
     * elementsFromPoint devuelve de arriba abajo, así que el contenido del
     * modal (el cuadro del banner, normalmente opaco) llega ANTES que su velo
     * y se compondría primero. Buscamos el velo más profundo y empezamos a
     * medir justo por debajo: lo que nos interesa es la página, no el banner
     * que la tapa.
     */
    let inicio = 0;
    for (let i = pila.length - 1; i >= 0; i--) {
      if (esVeloSuperpuesto(pila[i], estilos[i], ancho, alto)) {
        inicio = i + 1;
        break;
      }
    }

    let acumulado = null;

    for (let i = inicio; i < pila.length; i++) {
      const estilo = estilos[i];

      /* Una imagen tapa lo que haya debajo y no conocemos su color medio sin
         leer píxeles. Descartamos la muestra: darla por blanca sesgaría la
         decisión hacia invertir en webs con fotos oscuras.
         Vale tanto para background-image como para <img>, <video> y <canvas>:
         estos últimos pintan píxeles pero su background-color es transparente,
         así que sin esta comprobación se les atraviesa y se acaba midiendo el
         <html> que hay debajo de todo. En atresplayer.com eso daba blanco. */
      if (estilo.backgroundImage !== 'none' && estilo.backgroundImage.includes('url(')) {
        return null;
      }
      if (ETIQUETAS_QUE_PINTAN.has(pila[i].tagName)) return null;

      const color = analizarColor(estilo.backgroundColor);
      if (!color || color.a === 0) continue;

      acumulado = acumulado ? componer(acumulado, color) : color;
      if (acumulado.a >= 0.99) break;
    }

    /* Por debajo de todo está el lienzo del navegador, blanco por defecto. */
    return acumulado ? componer(acumulado, BLANCO) : BLANCO;
  }

  /**
   * Respaldo cuando ningún punto es medible (por ejemplo, una web enteramente
   * cubierta por una imagen): el color de fondo que declaran body y html.
   */
  function fondoDeclarado() {
    let acumulado = null;
    const capas = [
      document.body && getComputedStyle(document.body).backgroundColor,
      getComputedStyle(RAIZ).backgroundColor
    ];

    for (const capa of capas) {
      const color = analizarColor(capa);
      if (!color || color.a === 0) continue;
      acumulado = acumulado ? componer(acumulado, color) : color;
      if (acumulado.a >= 0.99) break;
    }

    return acumulado ? componer(acumulado, BLANCO) : BLANCO;
  }

  /**
   * Dimensiones utilizables del viewport. En pestañas abiertas en segundo plano
   * o precargadas, innerWidth/innerHeight pueden ser 0; clientWidth/clientHeight
   * del elemento raíz suele seguir siendo válido en esos casos.
   */
  function dimensionesViewport() {
    return {
      ancho: window.innerWidth || RAIZ.clientWidth || 0,
      alto: window.innerHeight || RAIZ.clientHeight || 0
    };
  }

  /** Luminancia media del texto visible, ponderada por longitud. */
  function luminanciaDelTexto(altoViewport) {
    const recorrido = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode(nodo) {
          if (!nodo.nodeValue || !nodo.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
          const padre = nodo.parentElement;
          if (!padre) return NodeFilter.FILTER_REJECT;
          const etiqueta = padre.tagName;
          if (etiqueta === 'SCRIPT' || etiqueta === 'STYLE' || etiqueta === 'NOSCRIPT') {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_ACCEPT;
        }
      }
    );

    let suma = 0;
    let peso = 0;
    let vistos = 0;

    while (recorrido.nextNode() && vistos < MAX_NODOS_TEXTO) {
      const padre = recorrido.currentNode.parentElement;
      const rect = padre.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      /* Nos quedamos con lo que el usuario ve o está a punto de ver. Sin una
         altura fiable no filtramos: es preferible medir de más que no medir. */
      if (altoViewport && (rect.top > altoViewport * 2 || rect.bottom < 0)) continue;

      const color = analizarColor(getComputedStyle(padre).color);
      if (!color || color.a < 0.3) continue;

      const longitud = Math.min(recorrido.currentNode.nodeValue.trim().length, 200);
      suma += luminancia(color) * longitud;
      peso += longitud;
      vistos++;
    }

    return peso > 0 ? { valor: suma / peso, muestras: vistos } : null;
  }

  /**
   * Decide si la página es «clara». Combina el fondo muestreado en una rejilla
   * del viewport con el color del texto para desempatar los casos grises.
   */
  function analizarPagina() {
    const { ancho, alto } = dimensionesViewport();
    /* Sin viewport, elementsFromPoint devuelve una pila vacía y todo parecería
       blanco: mejor no decidir y reintentar cuando la pestaña sea visible. */
    if (!ancho || !alto || !document.body) return null;

    /* Vive solo durante esta pasada: getComputedStyle devuelve un objeto vivo,
       así que reutilizarlo dentro del mismo análisis es seguro. */
    const cacheEstilos = new Map();
    const estiloDe = (el) => {
      let estilo = cacheEstilos.get(el);
      if (!estilo) { estilo = getComputedStyle(el); cacheEstilos.set(el, estilo); }
      return estilo;
    };

    const columnas = 5;
    const filas = 4;
    const muestras = [];

    for (let i = 1; i <= columnas; i++) {
      for (let j = 1; j <= filas; j++) {
        const x = (ancho * i) / (columnas + 1);
        const y = (alto * j) / (filas + 1);
        const color = fondoEnPunto(x, y, ancho, alto, estiloDe);
        if (color) muestras.push(luminancia(color));
      }
    }

    /* La mediana ignora los banners y cabeceras de color que sesgarían la media.
       Si no hubo ningún punto medible, recurrimos al fondo declarado. */
    muestras.sort((a, b) => a - b);
    const lumFondo = muestras.length
      ? muestras[Math.floor(muestras.length / 2)]
      : luminancia(fondoDeclarado());

    const texto = luminanciaDelTexto(alto);
    const lumTexto = texto ? texto.valor : null;
    const { esClara, razon } = decidir(lumFondo, lumTexto, muestras.length > 0);

    return {
      esClara,
      razon,
      lumFondo: Math.round(lumFondo * 100) / 100,
      lumTexto: lumTexto === null ? null : Math.round(lumTexto * 100) / 100,
      muestrasFondo: muestras.length,
      muestrasTexto: texto ? texto.muestras : 0
    };
  }

  // ---------------------------------------------------------------------------
  // Aplicación del efecto
  // ---------------------------------------------------------------------------

  function aplicarAjustes() {
    const estilo = RAIZ.style;
    estilo.setProperty('--nocturne-brillo', config.brillo / 100);
    estilo.setProperty('--nocturne-contraste', config.contraste / 100);
    estilo.setProperty('--nocturne-calidez', config.calidez / 100);
    estilo.setProperty('--nocturne-luz-medios', config.luzMedios / 100);
  }

  /**
   * Arranca lo que necesita un <body> ya existente: marcar las zonas oscuras y
   * vigilar el contenido que llegue después.
   *
   * Va aparte de activar() a propósito. activar() se llama por primera vez en
   * document_start, cuando todavía no hay <body>, así que ahí estas dos cosas
   * no pueden hacer nada. Y si el análisis posterior CONFIRMA el estado que ya
   * había, activar() no se vuelve a llamar, con lo que no había ninguna otra
   * ocasión de arrancarlas: las zonas oscuras nunca llegaban a marcarse.
   * Es idempotente, así que se puede llamar cuantas veces haga falta.
   */
  function asegurarEfectos() {
    if (RAIZ.getAttribute(ATRIBUTO) !== 'on' || !document.body) return;
    /* El observador primero: si fuese al revés se perderían las mutaciones
       ocurridas entre el escaneo y el momento de empezar a vigilar. */
    vigilarCambios();
    programarEscaneoDeFondos();
  }

  function activar(encendido) {
    RAIZ.setAttribute(ATRIBUTO, encendido ? 'on' : 'off');
    if (encendido) {
      aplicarAjustes();
      asegurarEfectos();
    } else {
      dejarDeVigilar();
    }
    /* Solo el documento principal: si lo mandara cada iframe, una página con
       veinte anuncios despertaría veinte veces al service worker para pintar
       el mismo distintivo. */
    if (esFramePrincipal) {
      chrome.runtime.sendMessage({
        tipo: 'nocturne:estado-pagina',
        encendido
      }).catch(() => {});
    }
  }

  /** ¿El elemento tiene texto propio? Si lo tiene, no debemos contra-invertirlo. */
  function tieneTextoPropio(el) {
    for (const nodo of el.childNodes) {
      if (nodo.nodeType === Node.TEXT_NODE && nodo.nodeValue.trim()) return true;
    }
    return false;
  }

  /**
   * Marca los elementos cuyo background-image sea un mapa de bits, para que el
   * CSS los devuelva a sus colores originales. Los degradados se quedan fuera:
   * esos deben invertirse con el resto de la interfaz.
   */
  /**
   * ¿Es un <svg> que representa una ilustración, y no un icono?
   *
   * Los SVG inline no están en la lista de medios a propósito: los iconos
   * monocromos heredan `currentColor` y tienen que invertirse junto al texto,
   * o se quedarían negros sobre el fondo ya oscuro. Pero una ilustración, un
   * gráfico o un logotipo a color llevan sus propios colores, y ahí invertir
   * es exactamente lo que no queremos.
   *
   * Los separamos por dos señales: tamaño de contenido, y color propio —un
   * degradado, una imagen incrustada o más de un color explícito—.
   */
  function esIlustracionSvg(el, rect) {
    if (el.namespaceURI !== 'http://www.w3.org/2000/svg') return false;
    if (el.tagName.toLowerCase() !== 'svg') return false;

    const caja = rect || el.getBoundingClientRect();
    if (caja.width * caja.height < 64 * 64) return false;

    if (el.querySelector('linearGradient, radialGradient, pattern, image')) return true;

    const colores = new Set();
    for (const hijo of el.querySelectorAll('[fill], [stroke], [stop-color]')) {
      for (const atributo of ['fill', 'stroke', 'stop-color']) {
        const valor = hijo.getAttribute(atributo);
        if (!valor) continue;
        if (valor === 'none' || valor === 'currentColor' || valor.startsWith('url(')) continue;
        colores.add(valor.toLowerCase());
      }
    }
    return colores.size >= 2;
  }

  /** ¿Hay ya un ancestro restaurado? Si lo hay, este elemento va incluido. */
  function tieneAncestroMarcado(el) {
    for (let p = el.parentElement; p && p !== RAIZ; p = p.parentElement) {
      if (p.classList.contains(CLASE_ORIGINAL)) return true;
    }
    return false;
  }

  /* Elementos ya resueltos, para no volver a pasarles getComputedStyle en cada
     pasada. Es lo que hace viable escanear en cada fotograma durante la carga. */
  const yaVistos = new WeakSet();

  function escanearFondos(raiz) {
    const elementos = raiz.querySelectorAll('*');
    const areaViewport = (window.innerWidth || RAIZ.clientWidth || 1280) *
                         (window.innerHeight || RAIZ.clientHeight || 800);
    const cargando = document.readyState !== 'complete';
    let procesados = 0;

    for (let i = 0; i < elementos.length; i++) {
      const el = elementos[i];
      if (el === RAIZ || el === document.body) continue;
      if (yaVistos.has(el)) continue;
      if (el.classList.contains(CLASE_MEDIO) ||
          el.classList.contains(CLASE_ORIGINAL)) continue;

      /* El tope va sobre los elementos NUEVOS de esta pasada, no sobre el
         total: así una página enorme se cubre en varios fotogramas en vez de
         quedarse a medias para siempre. */
      if (++procesados > MAX_ELEMENTOS_ESCANEO) break;

      const estilo = getComputedStyle(el);

      /*
       * Zonas que YA eran oscuras: barras de navegación negras, pies de página,
       * botones de color. El invert() del raíz las volvería claras, que es lo
       * contrario de lo que queremos, así que las devolvemos a su color.
       *
       * Va lo primero a propósito: es la única comprobación que no necesita
       * que el elemento tenga caja calculada, así que puede resolverse en
       * cuanto el nodo existe, sin esperar al layout.
       *
       * Marcamos solo la isla más externa: si un ancestro ya está restaurado,
       * este elemento viene con él y volver a invertirlo lo estropearía.
       */
      const fondoColor = analizarColor(estilo.backgroundColor);
      if (fondoColor && fondoColor.a >= 0.9 &&
          luminancia(fondoColor) < UMBRAL_ZONA_OSCURA) {
        yaVistos.add(el);
        if (!tieneAncestroMarcado(el)) el.classList.add(CLASE_ORIGINAL);
        continue;
      }

      /* Lo que queda sí depende del tamaño. Si el elemento aún no tiene caja y
         el documento sigue cargando, lo dejamos para la siguiente pasada en
         lugar de darlo por resuelto con datos que todavía no existen. */
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0 && cargando) continue;
      yaVistos.add(el);

      /* Ilustraciones y gráficos SVG: van con los medios, no con el texto. */
      if (esIlustracionSvg(el, rect)) {
        if (!tieneAncestroMarcado(el)) el.classList.add(CLASE_MEDIO);
        continue;
      }

      const fondoImagen = estilo.backgroundImage;
      if (fondoImagen === 'none' || !fondoImagen.includes('url(')) continue;
      if (tieneTextoPropio(el)) continue;

      /*
       * De las imágenes de fondo preservamos solo lo que parece contenido, y
       * eso es una franja de tamaños concreta:
       *
       *   - Por debajo de 64×64 casi siempre son iconos monocromos. Si los
       *     contra-invirtiéramos, un icono negro seguiría negro sobre el fondo
       *     ya oscuro, es decir, invisible. Mejor dejar que se inviertan.
       *   - Por encima de un cuarto del viewport son fondos de layout, no
       *     contenido. Contra-invertirlos deja toda esa zona clara: es lo que
       *     producía las zonas que se quedaban sin oscurecer.
       */
      const area = rect.width * rect.height;

      if (area < 64 * 64) continue;
      if (area > areaViewport * 0.25) continue;
      /* Si hay texto dentro, invertirlo con el fondo lo dejaría ilegible. */
      if (el.textContent && el.textContent.trim()) continue;
      if (tieneAncestroMarcado(el)) continue;

      el.classList.add(CLASE_MEDIO);
    }

    return procesados;
  }

  let escaneoPendiente = 0;
  let bucleDeCargaActivo = false;

  /* Lo levanta el observador de mutaciones; lo baja cada pasada del escaneo.
     Arranca en true para que la primera pasada siempre se ejecute. */
  let hayNodosNuevos = true;

  /* Techo por si la página nunca llega a "complete" —streams, long-polling,
     anuncios que no terminan—: sin él, el bucle seguiría gastando un hueco en
     cada fotograma indefinidamente. */
  const MAX_MS_BUCLE_CARGA = 10000;
  const PASADAS_VACIAS_PARA_PARAR = 3;

  /**
   * Mientras el documento carga, se comprueba en CADA fotograma.
   *
   * requestAnimationFrame se ejecuta justo antes de pintar, así que las zonas
   * oscuras quedan marcadas antes de que lleguen a verse. Sin esto, entre que
   * el filtro entra en document_start y termina de cargar el DOM, todo lo que
   * ya era oscuro se ve claro: en amazon.es son ~450 ms con la barra de
   * navegación (casi negra) en blanco.
   *
   * Sale barato por dos motivos: un fotograma sin nodos nuevos no hace nada de
   * nada, y escanearFondos() solo mira elementos que no haya visto antes.
   */
  function arrancarBucleDeCarga() {
    if (bucleDeCargaActivo) return;
    bucleDeCargaActivo = true;

    const inicio = performance.now();
    let vacias = 0;

    const paso = () => {
      /* Solo paramos si se ha decidido explícitamente NO oscurecer. Mientras el
         atributo está ausente seguimos trabajando: ese es el estado optimista,
         en el que el CSS ya está invirtiendo y por tanto las zonas que ya eran
         oscuras ya se están viendo claras. */
      if (RAIZ.getAttribute(ATRIBUTO) === 'off') { bucleDeCargaActivo = false; return; }

      let nuevos = 0;
      if (document.body) {
        /* En cuanto hay <body> se puede vigilar; es idempotente. */
        vigilarCambios();
        if (hayNodosNuevos) {
          hayNodosNuevos = false;
          nuevos = escanearFondos(document.body);
        }
      }
      vacias = nuevos > 0 ? 0 : vacias + 1;

      const cargada = document.readyState === 'complete';
      const agotado = performance.now() - inicio > MAX_MS_BUCLE_CARGA;

      /* Paramos cuando la página está cargada y ya no llega nada nuevo, o
         cuando se ha pasado de tiempo. A partir de ahí el observador basta, y
         cuesta muchísimo menos que mirar en cada fotograma. */
      if ((cargada && vacias >= PASADAS_VACIAS_PARA_PARAR) || agotado) {
        bucleDeCargaActivo = false;
        return;
      }

      requestAnimationFrame(paso);
    };

    requestAnimationFrame(paso);
  }

  function programarEscaneoDeFondos(raiz = document.body) {
    if (!raiz) return;

    if (document.readyState !== 'complete') {
      /* Durante la carga manda el bucle por fotograma. */
      hayNodosNuevos = false;
      escanearFondos(raiz);
      arrancarBucleDeCarga();
      return;
    }

    cancelAnimationFrame(escaneoPendiente);
    const ejecutar = () => { hayNodosNuevos = false; escanearFondos(raiz); };
    if ('requestIdleCallback' in window) {
      requestIdleCallback(ejecutar, { timeout: 1000 });
    } else {
      escaneoPendiente = requestAnimationFrame(ejecutar);
    }
  }

  /* Las SPAs inyectan nodos continuamente: hay que volver a marcarlos. */
  let temporizadorMutaciones = 0;
  function vigilarCambios() {
    if (observador || !document.body) return;
    observador = new MutationObserver((mutaciones) => {
      let novedad = false;
      for (const mutacion of mutaciones) {
        if (mutacion.addedNodes.length) { novedad = true; break; }
      }
      if (!novedad) return;

      hayNodosNuevos = true;

      /* Contenido nuevo puede significar que la SPA acaba de montar su interfaz
         y que la decisión anterior se tomó sobre una página en blanco. */
      programarReanalisis();

      /* Durante la carga ya hay un bucle mirando en cada fotograma: levantar la
         bandera es cuanto hace falta, y así los fotogramas en los que no llega
         nada nuevo no cuestan nada. Una vez cargada la página el bucle ya no
         corre, y es este observador quien programa la pasada. */
      if (bucleDeCargaActivo) return;

      clearTimeout(temporizadorMutaciones);
      temporizadorMutaciones = setTimeout(() => programarEscaneoDeFondos(), 400);
    });
    observador.observe(document.body, { childList: true, subtree: true });
  }

  function dejarDeVigilar() {
    observador?.disconnect();
    observador = null;
  }

  // ---------------------------------------------------------------------------
  // Decisión y ciclo de vida
  // ---------------------------------------------------------------------------

  function normalizarHost(host) {
    return (host || '').replace(/^www\./, '');
  }

  function reglaDelSitio() {
    return config.sitios?.[sitio] || 'auto';
  }

  /** Resolución inmediata, antes de poder medir nada: regla del sitio o caché. */
  function decisionPreliminar() {
    if (!config.activado) return false;
    const regla = reglaDelSitio();
    if (regla === 'siempre') return true;
    if (regla === 'nunca') return false;
    const enCache = config.cache?.[sitio];
    /* Sin caché mantenemos el oscurecido optimista del CSS: es preferible un
       destello oscuro en una web ya oscura que un fogonazo blanco. */
    return enCache ? enCache.clara : true;
  }

  function guardarEnCache(esClara) {
    /* Con hasta ocho reanálisis por página, escribir siempre serían ocho
       escrituras en disco para guardar el mismo valor. */
    if (config.cache?.[sitio]?.clara === esClara) return;

    const cache = { ...(config.cache || {}) };
    cache[sitio] = { clara: esClara, ts: Date.now() };

    /* Podamos las entradas más viejas para no engordar el almacenamiento. */
    const claves = Object.keys(cache);
    if (claves.length > 500) {
      claves
        .sort((a, b) => cache[a].ts - cache[b].ts)
        .slice(0, claves.length - 500)
        .forEach((clave) => delete cache[clave]);
    }

    config.cache = cache;
    chrome.storage.local.set({ cache }).catch(() => {});
  }

  /**
   * Las pestañas abiertas en segundo plano y las restauradas al arrancar pueden
   * no tener viewport todavía. En vez de decidir a ciegas, esperamos a que lo
   * tengan: hasta entonces sigue en pie el oscurecido optimista.
   */
  let esperandoViewport = false;
  function reintentarCuandoHayaViewport() {
    if (esperandoViewport) return;
    esperandoViewport = true;

    const comprobar = () => {
      const { ancho, alto } = dimensionesViewport();
      if (!ancho || !alto) return;
      document.removeEventListener('visibilitychange', comprobar);
      removeEventListener('resize', comprobar);
      esperandoViewport = false;
      requestAnimationFrame(confirmarConAnalisis);
    };

    document.addEventListener('visibilitychange', comprobar);
    addEventListener('resize', comprobar);
  }

  /**
   * ¿Hay evidencia suficiente para fiarse de este análisis?
   *
   * En una SPA, cuando llega el momento de medir, el framework puede no haber
   * pintado nada todavía. Entonces no hay ningún fondo que muestrear, sale el
   * blanco por defecto del navegador, y la página se juzga «clara». Si eso se
   * da por bueno, se le aplica el filtro a una web que en realidad es oscura y
   * queda del revés: clara. Es lo que pasaba en atresplayer.com.
   */
  function analisisFiable(analisis) {
    return analisis.muestrasFondo >= 6 || analisis.muestrasTexto >= 3;
  }

  /*
   * Una SPA monta su interfaz después de cargar, así que la primera decisión
   * puede haberse tomado sobre un documento en blanco. Volvemos a mirar cuando
   * llega contenido, con un tope para no estar midiendo indefinidamente.
   */
  const MAX_REANALISIS = 8;
  const ESPERA_REANALISIS = 600;
  /* Tope del antirrebote: pasado este tiempo se analiza aunque siga habiendo
     cambios. Sin él, una página con mutaciones continuas —un reproductor de
     vídeo actualizando su barra de progreso, un carrusel— reiniciaría la
     espera sin parar y el reanálisis no llegaría a ejecutarse nunca. */
  const MAX_ESPERA_REANALISIS = 2000;

  let reanalisisHechos = 0;
  let temporizadorReanalisis = 0;
  let primeraSolicitudReanalisis = 0;

  function programarReanalisis() {
    if (reanalisisHechos >= MAX_REANALISIS) return;
    if (!config.activado || reglaDelSitio() !== 'auto') return;

    const ahora = performance.now();
    if (!primeraSolicitudReanalisis) primeraSolicitudReanalisis = ahora;

    const ejecutar = () => {
      primeraSolicitudReanalisis = 0;
      reanalisisHechos++;
      confirmarConAnalisis();
    };

    clearTimeout(temporizadorReanalisis);

    if (ahora - primeraSolicitudReanalisis >= MAX_ESPERA_REANALISIS) {
      ejecutar();
      return;
    }

    temporizadorReanalisis = setTimeout(ejecutar, ESPERA_REANALISIS);
  }

  function confirmarConAnalisis() {
    if (!config.activado || reglaDelSitio() !== 'auto') return;

    const analisis = analizarPagina();
    if (!analisis) {
      reintentarCuandoHayaViewport();
      return;
    }

    ultimoAnalisis = analisis;

    /* Sin evidencia no se cachea: envenenar la caché con la lectura de un
       documento vacío condenaría al sitio a salir invertido en cada visita. */
    if (analisisFiable(analisis)) guardarEnCache(analisis.esClara);
    else programarReanalisis();

    const yaEncendido = RAIZ.getAttribute(ATRIBUTO) === 'on';
    if (analisis.esClara !== yaEncendido) activar(analisis.esClara);
  }

  function cuandoElDomEsteListo(callback) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', callback, { once: true });
    } else {
      callback();
    }
  }

  async function iniciar() {
    try {
      config = { ...CONFIG_POR_DEFECTO, ...(await chrome.storage.local.get(null)) };
    } catch {
      /* El service worker puede estar reiniciándose: seguimos con los valores
         por defecto y el CSS optimista ya está haciendo su trabajo. */
    }

    activar(decisionPreliminar());

    cuandoElDomEsteListo(() => {
      /* Algunas webs reescriben <head> al arrancar y se llevan por delante
         nuestra hoja; comprobarlo aquí es barato. */
      inyectarEstilos();
      confirmarConAnalisis();
      /* Ahora sí hay <body>: es el momento de marcar las zonas oscuras, tanto
         si el análisis ha cambiado el estado como si lo ha confirmado. */
      asegurarEfectos();
      /* Muchas webs terminan de aplicar sus estilos (o su tema) tras la carga
         completa, así que volvemos a mirar una vez más. */
      if (document.readyState !== 'complete') {
        addEventListener('load', () => {
          setTimeout(() => { confirmarConAnalisis(); asegurarEfectos(); }, 250);
        }, { once: true });
      }
    });

    /* Al volver atrás, Chrome restaura la página desde el bfcache sin volver a
       ejecutar el content script: sin esto se quedaría como estuviera. */
    addEventListener('pageshow', (evento) => {
      if (!evento.persisted) return;
      inyectarEstilos();
      aplicarAjustes();
      confirmarConAnalisis();
    });
  }

  // ---------------------------------------------------------------------------
  // Comunicación con el popup y el service worker
  // ---------------------------------------------------------------------------

  /** Aplica un cambio de configuración a esta página. */
  function aplicarConfiguracion(parcial) {
    if (!parcial) return;

    const activadoAntes = config.activado;
    const reglaAntes = reglaDelSitio();

    config = { ...config, ...parcial };
    aplicarAjustes();

    /* Brillo, contraste y calidez viven en variables CSS, así que
       aplicarAjustes() ya los ha aplicado. Solo un cambio de activación o de
       regla justifica volver a analizar. */
    const regla = reglaDelSitio();
    if (activadoAntes === config.activado && reglaAntes === regla) return;

    if (!config.activado) activar(false);
    else if (regla === 'siempre') activar(true);
    else if (regla === 'nunca') activar(false);
    else confirmarConAnalisis();
  }

  /*
   * Escuchar el almacenamiento y no solo los mensajes del popup es lo que hace
   * que el cambio llegue a TODAS las pestañas y frames a la vez. El popup solo
   * puede enviar mensajes a la pestaña activa, así que antes el resto de
   * pestañas ya abiertas se quedaban como estaban hasta refrescarlas a mano.
   */
  function alCambiarElAlmacenamiento(cambios, area) {
    if (area !== 'local') return;

    /* `cache` se reescribe en cada navegación y no cambia nada visible: dejarla
       pasar dispararía un reanálisis en todas las pestañas sin motivo. */
    const relevantes = {};
    for (const [clave, { newValue }] of Object.entries(cambios)) {
      if (clave === 'cache') continue;
      relevantes[clave] = newValue;
    }
    if (Object.keys(relevantes).length) aplicarConfiguracion(relevantes);
  }

  chrome.storage.onChanged.addListener(alCambiarElAlmacenamiento);

  /* Deja el sitio como estaba para que una instancia nueva pueda tomar el
     relevo sin heredar observadores ni escuchas de la anterior. */
  window.__nocturneDesmontar = () => {
    try {
      dejarDeVigilar();
      chrome.storage.onChanged.removeListener(alCambiarElAlmacenamiento);
      chrome.runtime.onMessage.removeListener(alRecibirMensaje);
    } catch {
      /* Contexto ya invalidado: no hay nada que soltar. */
    }
    /* Fuera la hoja antigua: si la extensión se ha actualizado, la nueva
       instancia inyecta la suya acto seguido. */
    document.getElementById(ID_ESTILOS)?.remove();
    delete window.__nocturneDesmontar;
  };

  function alRecibirMensaje(mensaje, _emisor, responder) {
    switch (mensaje?.tipo) {
      case 'nocturne:consultar':
        responder({
          sitio,
          encendido: RAIZ.getAttribute(ATRIBUTO) === 'on',
          regla: reglaDelSitio(),
          analisis: ultimoAnalisis
        });
        return true;

      case 'nocturne:reanalizar': {
        config = { ...config, ...(mensaje.config || {}) };
        delete config.cache?.[sitio];
        ultimoAnalisis = analizarPagina();
        if (ultimoAnalisis) {
          guardarEnCache(ultimoAnalisis.esClara);
          /* Una regla manual manda sobre lo que diga el análisis. */
          const regla = reglaDelSitio();
          const encendido = !config.activado ? false
            : regla === 'siempre' ? true
            : regla === 'nunca' ? false
            : ultimoAnalisis.esClara;
          activar(encendido);
        }
        responder({ ok: true, analisis: ultimoAnalisis });
        return true;
      }

      case 'nocturne:configuracion':
        aplicarConfiguracion(mensaje.config);
        responder({ ok: true });
        return true;

      default:
        return false;
    }
  }

  chrome.runtime.onMessage.addListener(alRecibirMensaje);

  /*
   * En marcha desde document_start, sin esperar a <body> ni a la config.
   *
   * Aquí estaba el error de la versión anterior: el bucle por fotograma era
   * correcto, pero solo arrancaba desde asegurarEfectos(), que se llama en
   * DOMContentLoaded. O sea que empezaba a vigilar justo cuando terminaba el
   * intervalo que tenía que cubrir. En amazon.es eso son ~500 ms con la barra
   * de navegación en blanco.
   *
   * El propio bucle comprueba si ya hay <body> en cada pasada, así que puede
   * empezar con el documento todavía vacío.
   */
  arrancarBucleDeCarga();

  iniciar();
})();
