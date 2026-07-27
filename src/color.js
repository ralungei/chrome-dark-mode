/*
 * Nocturne — utilidades de color.
 *
 * Va en un archivo aparte por dos motivos: son funciones puras (fáciles de
 * probar sin navegador, ver tools/test_color.js) y son la única parte del
 * proyecto donde un error se traduce directamente en una decisión equivocada.
 *
 * Se carga antes que content.js y expone su API en globalThis.NocturneColor,
 * que es la forma idiomática de compartir código entre content scripts sin
 * empaquetador.
 */
(() => {
  'use strict';

  /* Zona gris en la que el fondo no decide por sí solo y desempata el texto. */
  const ZONA_DUDOSA = [0.35, 0.62];

  /* Por encima de esto, el texto de la página es claro. Y el texto claro solo
     tiene sentido sobre fondo oscuro: nadie escribe en blanco sobre blanco. */
  const UMBRAL_TEXTO_CLARO = 0.55;

  const cache = new Map();
  let lienzo;

  /**
   * Normaliza colores que no vienen en forma rgb()/rgba() —oklch(), lab(),
   * color(srgb …), nombres— apoyándose en el propio motor del navegador:
   * al asignar y releer fillStyle, Canvas devuelve la forma canónica.
   * Fuera del navegador simplemente no está disponible.
   */
  function normalizarConLienzo(valor) {
    if (typeof document === 'undefined') return null;
    if (!lienzo) {
      try {
        lienzo = document.createElement('canvas').getContext('2d');
      } catch {
        return null;
      }
    }
    if (!lienzo) return null;
    try {
      /* Si el valor es inválido, fillStyle no cambia; el centinela lo detecta. */
      lienzo.fillStyle = '#000000';
      lienzo.fillStyle = valor;
      const normalizado = lienzo.fillStyle;
      return normalizado === '#000000' && !/^(#000000|black|rgba?\(0[,\s])/i.test(valor.trim())
        ? null
        : normalizado;
    } catch {
      return null;
    }
  }

  const RGB = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i;
  const HEX = /^#([0-9a-f]{3,8})$/i;

  /** Convierte cualquier color CSS a {r, g, b, a}, o null si no se reconoce. */
  function analizarColor(valor, _profundidad = 0) {
    if (!valor || typeof valor !== 'string') return null;

    const clave = valor.trim();
    if (cache.has(clave)) return cache.get(clave);
    if (clave === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };

    let resultado = null;

    const rgb = RGB.exec(clave);
    const hex = HEX.exec(clave);

    if (rgb) {
      const alfaCruda = rgb[4];
      const alfa = alfaCruda === undefined
        ? 1
        : (alfaCruda.endsWith('%') ? parseFloat(alfaCruda) / 100 : parseFloat(alfaCruda));
      resultado = {
        r: Math.min(255, +rgb[1]),
        g: Math.min(255, +rgb[2]),
        b: Math.min(255, +rgb[3]),
        a: Math.max(0, Math.min(1, alfa))
      };
    } else if (hex) {
      let d = hex[1];
      if (d.length === 3 || d.length === 4) d = [...d].map((c) => c + c).join('');
      if (d.length === 6 || d.length === 8) {
        resultado = {
          r: parseInt(d.slice(0, 2), 16),
          g: parseInt(d.slice(2, 4), 16),
          b: parseInt(d.slice(4, 6), 16),
          a: d.length === 8 ? parseInt(d.slice(6, 8), 16) / 255 : 1
        };
      }
    } else if (_profundidad === 0) {
      const normalizado = normalizarConLienzo(clave);
      if (normalizado) resultado = analizarColor(normalizado, 1);
    }

    cache.set(clave, resultado);
    return resultado;
  }

  /** Composición «source-over»: `encima` pintado sobre `debajo`. */
  function componer(encima, debajo) {
    const a = encima.a + debajo.a * (1 - encima.a);
    if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
    const mezcla = (ce, cd) => (ce * encima.a + cd * debajo.a * (1 - encima.a)) / a;
    return {
      r: mezcla(encima.r, debajo.r),
      g: mezcla(encima.g, debajo.g),
      b: mezcla(encima.b, debajo.b),
      a
    };
  }

  /** Luminancia relativa según WCAG 2.x: 0 = negro, 1 = blanco. */
  function luminancia({ r, g, b }) {
    const lineal = (c) => {
      c /= 255;
      return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lineal(r) + 0.7152 * lineal(g) + 0.0722 * lineal(b);
  }

  /**
   * Regla de decisión: ¿esta página es «clara» y merece invertirse?
   *
   * Los extremos los resuelve el fondo. En la franja intermedia —grises,
   * cremas, azules apagados— el fondo no basta, así que gana quien tenga más
   * contraste: si el texto es más oscuro que su fondo, estamos ante el patrón
   * clásico de documento claro.
   *
   * `fondoMedido` dice si ese valor sale de puntos reales del viewport o es el
   * respaldo declarado por body/html. Cuando no se ha podido medir nada —una
   * web cuyo fondo es todo imágenes, típico de plataformas de vídeo— el
   * respaldo suele ser blanco simplemente porque nadie declaró nada, y darlo
   * por bueno acaba invirtiendo una web oscura. Ahí manda el texto, que es
   * señal casi infalible: nadie escribe en blanco sobre fondo blanco.
   */
  function decidir(lumFondo, lumTexto, fondoMedido = true) {
    const hayTexto = lumTexto !== null && lumTexto !== undefined;

    /*
     * El texto claro manda sobre todo lo demás, incluso sobre un fondo medido.
     *
     * Medido en atresplayer.com: el texto da luminancia 0.979 —blanco— y aun
     * así 16 de 20 muestras del fondo daban 1.0, porque la página declara
     * `html { background: #fff }` y lo que se ve encima lo pintan <img>, que
     * no tienen color de fondo propio. Texto de 0.979 sobre fondo de 1.0 sería
     * ilegible: si eso sale de la medición, la medición está mal y el texto es
     * el único dato de fiar.
     */
    if (hayTexto && lumTexto >= UMBRAL_TEXTO_CLARO) {
      return { esClara: false, razon: 'texto claro' };
    }

    if (!fondoMedido && hayTexto) {
      const esClara = lumTexto < 0.5;
      return {
        esClara,
        razon: esClara ? 'texto oscuro, fondo no medible' : 'texto claro, fondo no medible'
      };
    }

    if (lumFondo >= ZONA_DUDOSA[1]) return { esClara: true, razon: 'fondo claro' };
    if (lumFondo <= ZONA_DUDOSA[0]) return { esClara: false, razon: 'fondo oscuro' };

    if (hayTexto) {
      const esClara = lumTexto < lumFondo;
      return {
        esClara,
        razon: esClara ? 'texto oscuro sobre gris' : 'texto claro sobre gris'
      };
    }
    return { esClara: lumFondo > 0.5, razon: 'sin texto medible' };
  }

  globalThis.NocturneColor = {
    ZONA_DUDOSA,
    UMBRAL_TEXTO_CLARO,
    analizarColor,
    componer,
    luminancia,
    decidir,
    BLANCO: { r: 255, g: 255, b: 255, a: 1 }
  };
})();
