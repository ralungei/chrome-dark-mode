/*
 * Nocturne — la hoja de estilos del efecto, como cadena.
 *
 * Va aquí y no en un .css registrado por el service worker por fiabilidad: el
 * content script siempre se ejecuta, mientras que el registro dinámico depende
 * de que el service worker esté vivo y haya llegado a registrarlo. Cuando no
 * lo estaba, se ponía el atributo pero no existía el CSS que lo aplica, y la
 * página simplemente no se oscurecía.
 *
 * Inyectándola desde content.js en document_start entra antes del primer
 * pintado, que es lo que evita el destello blanco.
 */
(() => {
  'use strict';

  /*
   * Sobre el contraste por defecto (0.8): una inversión pura convierte el
   * blanco en negro absoluto y el negro en blanco absoluto, y ese par
   * #000/#fff cansa la vista. contrast() comprime hacia el gris medio:
   *
   *     salida = (entrada - 0.5) × k + 0.5
   *
   * Con k = 0.8, el fondo blanco acaba en #191919 y el texto negro en #e6e6e6.
   * Negro grisáceo y blanco apagado, que es lo que se lee cómodo.
   */
  const RAIZ_ENCENDIDA = 'html:not([data-nocturne]), html[data-nocturne="on"]';

  /* Imágenes y similares: hay que devolverlos a sus colores originales. */
  const MEDIOS = 'img, video, canvas, iframe, embed, object, .nocturne-medio';

  /* Zonas que YA eran oscuras en la web original: barras de navegación negras,
     pies de página, botones de color. El invert() del raíz las volvería
     claras, que es justo lo contrario de lo que queremos. */
  const ORIGINALES = '.nocturne-original';

  const TODO_PRESERVADO = `${MEDIOS}, ${ORIGINALES}`;

  const FILTRO_OSCURO = `
    invert(1)
    hue-rotate(180deg)
    brightness(var(--nocturne-brillo, 1))
    contrast(var(--nocturne-contraste, 0.8))
    sepia(var(--nocturne-calidez, 0))`;

  globalThis.NocturneEstilos = `
${RAIZ_ENCENDIDA} {
  background-color: #ffffff !important;
  color-scheme: light !important;
  filter: ${FILTRO_OSCURO} !important;
}

/*
 * El brightness() va PRIMERO en la cadena a propósito. Los filtros se aplican
 * en orden, así que con brightness(b) antes de invert(1) la imagen queda en
 * 1 − b·x, y cuando el raíz la invierte otra vez el resultado neto es b·x: la
 * imagen original multiplicada por b. Si el brightness fuese después del
 * invert daría 1 − b + b·x, que aclara las sombras en vez de atenuar.
 */
:is(${RAIZ_ENCENDIDA}) :is(${MEDIOS}) {
  filter:
    brightness(var(--nocturne-luz-medios, 0.88))
    invert(1)
    hue-rotate(180deg) !important;
}

/* Las zonas ya oscuras vuelven a su color exacto, sin atenuar: no son
   contenido que deslumbre, son la interfaz de la propia web. */
:is(${RAIZ_ENCENDIDA}) ${ORIGINALES} {
  filter: invert(1) hue-rotate(180deg) !important;
}

/* Nada se invierte dos veces. Un logo dentro de una cabecera ya restaurada, o
   una zona oscura dentro de otra, ya están en su color correcto. Esta regla
   gana por especificidad al llevar un selector compuesto más. */
:is(${RAIZ_ENCENDIDA}) :is(${TODO_PRESERVADO}) :is(${TODO_PRESERVADO}) {
  filter: none !important;
}

/*
 * Pantalla completa y diálogos modales viven en el «top layer», y ahí un
 * elemento DEJA DE HEREDAR el filter de sus ancestros. El invert() del raíz no
 * les llega, pero su contra-inversión sí, así que se queda sola y los pinta en
 * negativo: es lo que pasaba al poner un vídeo a pantalla completa.
 *
 * En pantalla completa no tocamos nada. Un vídeo debe verse con sus colores, y
 * los reproductores ya traen su propia interfaz oscura.
 *
 * La pseudo-clase va repetida (:fullscreen:fullscreen) para subir la
 * especificidad por encima de la regla de anidamiento de arriba, que si no
 * ganaría y volvería a dejar el vídeo invertido.
 */
:is(${RAIZ_ENCENDIDA}) :fullscreen:fullscreen,
:is(${RAIZ_ENCENDIDA}) :fullscreen:fullscreen :is(${TODO_PRESERVADO}) {
  filter: none !important;
}

/* Un <dialog> modal tiene el mismo problema, pero ahí sí queremos oscurecerlo:
   es interfaz de la web, no contenido audiovisual. Sus imágenes y vídeos siguen
   contra-invirtiéndose con las reglas de arriba. */
:is(${RAIZ_ENCENDIDA}) dialog:modal {
  filter: ${FILTRO_OSCURO} !important;
}

/* Picture-in-picture sale igualmente del árbol de renderizado del documento.
   Va en su propia regla porque :picture-in-picture es más reciente que el resto
   de selectores: si el navegador no la reconoce, descarta solo esta. */
:is(${RAIZ_ENCENDIDA}) :picture-in-picture:picture-in-picture {
  filter: none !important;
}

@media print {
  ${RAIZ_ENCENDIDA} {
    filter: none !important;
    background-color: transparent !important;
    color-scheme: normal !important;
  }
  :is(${RAIZ_ENCENDIDA}) :is(${TODO_PRESERVADO}) { filter: none !important; }
}
`;
})();
