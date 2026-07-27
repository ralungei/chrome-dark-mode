# Nocturne

Extensión de Chrome (Manifest V3) que detecta si una página tiene fondo claro y
le aplica un modo oscuro automáticamente, sin destello blanco previo.

## Instalación para desarrollo

1. Abre `chrome://extensions`.
2. Activa **Modo de desarrollador** (arriba a la derecha).
3. **Cargar descomprimida** y selecciona esta carpeta.

Tras cualquier cambio en el código, pulsa el botón de recargar de la tarjeta de
la extensión y refresca las pestañas abiertas.

## Interfaz

Un botón grande de activado/desactivado, y un enlace para omitir el sitio en el
que estés. Nada más. **Alt+Shift+D** hace lo mismo que ese enlace sin abrir el
popup.

## Cómo decide si una página es clara

Contar rectángulos blancos parece lo intuitivo, pero el DOM no es un lienzo de
rectángulos: hay solapamientos, transparencias y elementos fuera de pantalla.
En su lugar se mide **lo que realmente se pinta**:

1. **Muestreo por puntos.** Una rejilla de 5×4 puntos sobre el viewport. En cada
   uno, `document.elementsFromPoint()` da la pila de elementos y se compone su
   `background-color` de arriba abajo respetando el alfa.
2. **Luminancia relativa** (fórmula WCAG 2.x) de cada muestra, y se toma la
   **mediana** — no la media, para que una cabecera de color o un banner no
   arrastren el resultado.
3. **Color del texto.** Se recorren hasta 80 nodos de texto visibles y se
   promedia la luminancia de su color, ponderada por longitud.
4. **Decisión** (`src/color.js`): los extremos los resuelve el fondo; en la
   franja intermedia (0.35–0.62) desempata el texto, porque *texto más oscuro
   que su fondo* es la firma del documento claro.

Cuesta unos 5–10 ms y el resultado se cachea por dominio.

Los puntos que caen sobre una imagen de fondo se **descartan** en vez de
contarse como blancos: darlos por claros sesgaría la decisión en webs con fotos
oscuras. Si ningún punto es medible, se recurre al `background-color` declarado
por `<body>` y `<html>`.

### SPAs: medir antes de que exista la página

El fallo más grave que ha tenido esto, y el más contraintuitivo: en
`atresplayer.com` —una web **oscura**— la extensión la ponía **clara**.

La cadena era esta. Al llegar el momento de medir, el framework todavía no ha
pintado nada, así que `elementsFromPoint()` devuelve una pila vacía. Eso se
daba por «fondo blanco», la página se juzgaba clara, y se le aplicaba el
filtro. Cuando la aplicación montaba después su interfaz oscura, el filtro se
la invertía: oscuro → claro. Y la decisión quedaba cacheada, con lo que se
repetía en cada visita.

Tres cambios lo cierran:

1. **Una pila vacía devuelve `null`, no blanco.** No hay nada pintado ahí; dar
   por hecho un color es inventarse el dato. Al descartarse todas las muestras
   se recurre al `background-color` declarado por `<body>` y `<html>`, que en
   una SPA con tema oscuro ya está puesto desde el primer momento aunque no
   haya contenido.
2. **No se cachea sin evidencia.** Hacen falta al menos 6 muestras de fondo o
   3 de texto. Envenenar la caché con la lectura de un documento en blanco
   condenaría al sitio a salir invertido en todas las visitas siguientes.
3. **Se vuelve a analizar cuando llega contenido**, con antirrebote de 600 ms y
   un tope de 8 veces. Cubre el caso de la aplicación que monta su interfaz
   tarde, o que cambia de tema sobre la marcha.

   El antirrebote lleva además un **tope de 2 s**. Sin él, una página con
   mutaciones continuas —un reproductor de vídeo actualizando su barra de
   progreso— reiniciaría la espera en cada cambio y el reanálisis no llegaría
   a ejecutarse nunca.

### El texto claro manda sobre todo

Medido **dentro de Chrome, sobre la página real** de atresplayer.com:

```
texto:  luminancia 0.979   ← blanco
fondo:  16 de 20 muestras dan 1.0
html:   background-color: rgb(255, 255, 255)
```

La página declara `html { background: #fff }`, y lo que se ve encima lo pintan
elementos `<img>`. Un `<img>` no tiene color de fondo propio, así que el
muestreo lo atravesaba y acababa leyendo ese blanco de debajo de todo.

Texto de 0.979 sobre fondo de 1.0 sería ilegible. **Si esa combinación sale de
la medición, la medición está mal**, y el texto es el único dato de fiar: nadie
escribe en blanco sobre blanco. Así que el texto claro (≥ 0.55) decide por sí
solo que la página es oscura, por encima de cualquier fondo medido.

Esto obligó a corregir una suposición que llevaba fijada en las pruebas desde
el primer día: que un fondo muy claro debía invertirse *aunque* el texto
también fuese claro. Fondo claro con texto claro no es una página fea, es una
página oscura mal medida.

Como refuerzo, `<img>`, `<video>` y `<canvas>` cuentan ahora como tapa al
muestrear: pintan píxeles aunque su `background-color` sea transparente.

### Cuando el fondo no se puede medir

Y aun así seguía fallando en `atresplayer.com`, por otro motivo distinto:
**una web cuyo fondo son todo imágenes**.

Los puntos que caen sobre un `background-image` se descartan, porque no se
conoce su color sin leer píxeles. En una plataforma de vídeo, con su hero y sus
carátulas, se descartan *todos*. Se recurre entonces al color declarado por
`<body>` y `<html>` — pero ahí nadie declaró nada, porque el fondo lo pintan
las imágenes. Sale blanco, se juzga clara, y una web oscura acaba invertida.

La señal correcta en ese caso es **el texto**: nadie escribe en blanco sobre
fondo blanco. Así que `decidir()` recibe si el fondo se ha podido medir de
verdad o es el respaldo declarado, y cuando no se ha medido nada manda el
texto: texto claro → página oscura, no tocar.

Cuando el fondo sí se ha medido, sigue mandando él; el texto solo desempata en
la franja intermedia, como siempre.

### Banners de consentimiento

La primera vez que entras en un sitio, lo que hay delante de la página es el
banner de cookies. Casi siempre es un velo `position: fixed` que cubre todo el
viewport, y medirlo hacía que la página se juzgara oscura y no se aplicara nada;
a la segunda visita, sin banner, funcionaba. Ese era el «la primera vez que
entro no se aplica».

Medido en `xataka.com`, el velo de Didomi es exactamente esto:

```
DIV.didomi-popup-backdrop   position: fixed   inset: 0 0 0 0   z-index: 2147483641
```

Así que `fondoEnPunto()` busca en la pila el velo más profundo —`fixed`,
`absolute` o `sticky` cubriendo ≥90% del viewport— y empieza a medir **justo por
debajo**. El orden importa: `elementsFromPoint()` devuelve de arriba abajo, y el
cuadro del diálogo (opaco) llega antes que su propio velo, así que componer
desde el principio dejaba que ese cuadro decidiera por toda la página.

## Cómo oscurece

Filtro de inversión sobre el elemento raíz:

```css
filter: invert(1) hue-rotate(180deg) brightness(…) contrast(0.8) sepia(…);
```

El `hue-rotate(180deg)` devuelve los tonos a su sitio tras la inversión, de modo
que los rojos siguen siendo rojos y no cian.

El `contrast(0.8)` no es decorativo. Una inversión pura convierte el blanco en
negro absoluto y el negro en blanco absoluto, y ese par #000/#fff cansa la
vista. `contrast()` comprime hacia el gris medio:

    salida = (entrada − 0.5) × k + 0.5

Con k = 0.8 el fondo blanco acaba en **#191919** y el texto negro en **#e6e6e6**:
negro grisáceo y blanco apagado, que es lo que se lee cómodo.

### Imágenes y medios

A `img`, `video`, `canvas`, `iframe`, `embed` y `object` se les aplica la
transformación inversa para devolverlos a sus colores originales, con una
atenuación para que no deslumbren sobre el fondo oscuro:

```css
filter: brightness(0.88) invert(1) hue-rotate(180deg);
```

El `brightness` va **primero** en la cadena a propósito. Los filtros se aplican
en orden, así que con `brightness(b)` antes de `invert(1)` la imagen queda en
`1 − b·x`, y cuando el raíz la invierte otra vez el resultado neto es `b·x`: la
imagen original multiplicada por b. Si el `brightness` fuese después del
`invert`, daría `1 − b + b·x`, que **aclara las sombras** en vez de atenuar.

### Pantalla completa y el «top layer»

Un elemento a pantalla completa se promociona al **top layer**, y ahí **deja de
heredar el `filter` de sus ancestros**. El `invert(1)` del raíz no le llega,
pero su contra-inversión sí: se queda sola y pinta el vídeo en negativo. Es lo
que pasaba al ver un vídeo a pantalla completa.

En pantalla completa no se toca nada: un vídeo debe verse con sus colores, y los
reproductores ya traen su propia interfaz oscura. La pseudo-clase va repetida
(`:fullscreen:fullscreen`) para subir la especificidad por encima de la regla de
anidamiento, que si no ganaría y volvería a dejarlo invertido.

`<dialog>` modal y picture-in-picture viven en el mismo top layer y tienen el
mismo problema. Al diálogo sí se le aplica el filtro —es interfaz de la web, no
contenido audiovisual—; al PiP no.

### Zonas que ya eran oscuras

Este es el punto donde el enfoque por filtro se rompe si no se trata: **una
página clara puede tener secciones oscuras** —barras de navegación negras, pies
de página, botones de color— y el `invert(1)` global las vuelve claras. Medido
sobre webs reales:

| Página | Zonas opacas | Oscuras que se volverían claras |
|---|---:|---:|
| xataka.com | 57 | **29** (cabecera `rgb(33,42,52)` → beige) |
| elpais.com | 8 | 2 (botones azules → naranja claro) |

La solución es marcarlas con `.nocturne-original` y contra-invertirlas, igual
que a las imágenes pero sin atenuar: no son contenido que deslumbre, son la
interfaz de la propia web.

El detalle que lo hace funcionar es marcar **solo la isla más externa**. En
Xataka hay cabeceras oscuras dentro de contenedores oscuros: si se marcaran
todas, la de dentro se invertiría dos veces y volvería a salir clara. El escaneo
comprueba si algún ancestro ya está marcado antes de marcar (58 elementos
marcados, 36 saltados por ese motivo), y una regla CSS de mayor especificidad
pone `filter: none` a cualquier elemento preservado dentro de otro.

El umbral es luminancia < 0.35, que sobre webs reales separa bien las barras y
botones de color de las tarjetas grises que sí conviene invertir.

### Ilustraciones SVG

Los `<svg>` inline **no** están en la lista de medios a propósito: los iconos
monocromos heredan `currentColor` y tienen que invertirse junto al texto, o se
quedarían negros sobre el fondo ya oscuro.

Pero una ilustración, un gráfico o un logotipo a color llevan sus propios
colores, y ahí invertir es exactamente lo contrario de lo que se quiere. Se
separan por dos señales: **tamaño de contenido** (≥ 64×64) y **color propio** —un
degradado, una imagen incrustada, o más de un color explícito que no sea
`currentColor`—.

Este caso apareció al generar la comparativa del README: la ilustración del
ejemplo salía en negativo, con el cielo del atardecer invertido.

### Qué imágenes de fondo se preservan

Los elementos con `background-image` de mapa de bits se marcan con
`.nocturne-medio`, pero solo dentro de una franja de tamaños:

- **Menos de 64×64**: son iconos monocromos. Preservarlos dejaría un icono negro
  invisible sobre el fondo ya oscuro, así que se dejan invertir.
- **Más de un cuarto del viewport**, o con texto dentro: son fondos de layout,
  no contenido. Contra-invertirlos dejaba toda esa zona clara.

Los degradados CSS quedan fuera a propósito: esos sí deben invertirse.

### Cuándo se escanea, y por qué en cada fotograma

Aquí estaba el fallo de «momentáneamente pone cosas oscuras a claras». El
filtro entra en `document_start`, pero las zonas oscuras no se marcaban hasta
`DOMContentLoaded`. Medido en `amazon.es`: el primer byte llega a los 72 ms y
`DOMContentLoaded` a los **518 ms**, así que durante casi medio segundo la barra
de navegación —`rgb(19,25,33)`, prácticamente negra— se veía **blanca**.

La solución es escanear en `requestAnimationFrame`, que se ejecuta justo antes
de pintar: las zonas quedan marcadas antes de que lleguen a verse.

**El bucle arranca en `document_start`**, sin esperar a `<body>` ni a que se
lea la configuración; comprueba en cada pasada si el `<body>` ya existe. Ese
detalle es el que importa: en un primer intento el bucle era correcto pero
colgaba de `asegurarEfectos()`, que se llama en `DOMContentLoaded` — o sea que
empezaba a vigilar justo cuando terminaba el intervalo que debía cubrir, y el
destello seguía intacto.

Por el mismo motivo, el bucle solo se detiene si el atributo vale
explícitamente `"off"`. Mientras está ausente —el estado optimista, en el que
el CSS ya está invirtiendo— hay que seguir trabajando, porque es justo entonces
cuando las zonas oscuras se están viendo claras.

Hacer eso de forma ingenua sería carísimo. Tres cosas lo hacen viable:

1. **`WeakSet` de elementos ya resueltos.** Cada pasada solo mira lo que no ha
   visto antes. Medido en amazon.es (2301 elementos): primera pasada **8 ms**,
   siguientes **0,2 ms**. Sin esto, cada fotograma costaría los 8 ms enteros —
   unos 250 ms de CPU durante la carga.
2. **Bandera del observador de mutaciones.** Un fotograma en el que no ha
   llegado ningún nodo nuevo no hace absolutamente nada, ni siquiera el
   `querySelectorAll`.
3. **Condición de parada.** El bucle termina cuando la página está cargada y
   van tres pasadas sin novedades, con un techo de 10 s por si nunca llega a
   `complete` (streams, long-polling, anuncios que no terminan). Sin ese corte
   se quedaría consumiendo un hueco en cada fotograma para siempre. Está
   cubierto por una prueba de regresión.

A partir de ahí toma el relevo el `MutationObserver` con antirrebote, que es
mucho más barato que mirar en cada fotograma.

### Otras decisiones de coste

Medido sobre `amazon.es`, una página con 9707 reglas CSS repartidas en 36 hojas:

- **Los iframes de rastreo no montan nada.** El script corre en todos los
  frames porque los iframes de contenido hay que oscurecerlos por dentro, pero
  los de 0×0 y 1×1 —píxeles de seguimiento, sondas de anuncios— se descartan
  antes de hacer nada. Si no, cada uno montaría hoja de estilos, lectura de
  configuración, bucle por fotograma y observador, para algo que nadie ve. Los
  dos iframes de amazon.es son de este tipo.
- **Un solo `getComputedStyle` por elemento y análisis.** Los 20 puntos del
  muestreo comparten `html`, `body` y los contenedores de la maquetación, así
  que el estilo se reutiliza dentro de la misma pasada.
- **Solo se escribe en disco si la decisión cambia.** Con hasta ocho
  reanálisis, escribir siempre eran ocho escrituras para guardar el mismo
  valor.
- **El distintivo del icono lo pinta solo el documento principal.** Si lo
  mandara cada iframe, una página con veinte anuncios despertaría veinte veces
  al service worker para pintar lo mismo.
- **Se eliminó la detección de `prefers-color-scheme` en las hojas de la
  página.** Costaba 1,8 ms por análisis —recorría las 9707 reglas— y su
  resultado no lo usaba nadie: unos 16 ms por página tirados.

La comprobación de zona oscura va **la primera** del escaneo a propósito: es la
única que no necesita que el elemento tenga caja calculada, así que se resuelve
en cuanto el nodo existe, sin esperar al layout. Lo que sí depende del tamaño
—ilustraciones SVG e imágenes de fondo— se aplaza a la siguiente pasada si el
elemento aún no tiene dimensiones, en vez de darlo por resuelto con datos que
todavía no existen.

## El destello blanco

Es el detalle que separa una extensión usable de una que molesta. La hoja de
estilos vive como cadena en `src/estilos.js` y la inyecta el content script en
`document_start`, de forma síncrona: entra antes del primer pintado.

Mientras `<html>` no tenga el atributo `data-nocturne`, el CSS oscurece de forma
**optimista**. Es preferible un destello oscuro en una web ya oscura que un
fogonazo blanco en la cara. El content script resuelve en milisegundos con la
caché del dominio y fija `data-nocturne="on"` u `"off"`; al terminar de cargar
el DOM mide de verdad y corrige si hace falta.

> **Nota de diseño.** En la v0.1 la hoja la registraba el service worker con
> `chrome.scripting.registerContentScripts`. Eso hacía que el efecto dependiera
> de dos mecanismos independientes: si el registro no había llegado a ocurrir,
> el content script marcaba la página como oscurecida pero no existía el CSS que
> lo aplicase, y no pasaba nada hasta que algo despertaba al worker. Un único
> mecanismo es menos elegante sobre el papel y mucho más fiable en la práctica.

## Por qué no hace falta refrescar la página

Un content script solo entra al cargar un documento, así que hay dos momentos en
los que una pestaña ya abierta se puede quedar descolgada. Los dos están
resueltos:

**Al recargar la extensión.** Las pestañas abiertas se quedan con la instancia
anterior del content script, con su contexto ya invalidado: sus llamadas a
`chrome.*` fallan y su `MutationObserver` sigue enganchado. Hay dos piezas:

- La reinyección se lanza **al arrancar el service worker**, no desde
  `onInstalled`: ese evento no se dispara de forma fiable al pulsar «recargar»
  en una extensión sin empaquetar, y era el motivo de que siguiera haciendo
  falta refrescar. Lo que sí ocurre siempre al recargar es que el worker
  arranca de cero. La marca vive en `chrome.storage.session`, que se vacía
  justo cuando la extensión se recarga, así que la reinyección ocurre una vez
  por vida de la extensión y no cada vez que el worker despierta.
- Un guard del tipo `if (ya está) return` dejaba mandando a la instancia
  muerta, así que cada instancia publica `window.__nocturneDesmontar()` y la
  nueva desmonta a la anterior antes de tomar el relevo.

**Al cambiar la configuración.** El popup solo puede enviar mensajes a la
pestaña activa, así que el resto de pestañas abiertas se quedaban como estaban.
Ahora cada content script escucha `chrome.storage.onChanged` directamente: el
popup se limita a escribir en el almacenamiento y el cambio llega a todas las
pestañas y frames a la vez. Los cambios de la clave `cache` se ignoran, porque
se reescribe en cada navegación y no altera nada visible.

## Estructura

```
manifest.json
src/
  estilos.js     La hoja del efecto, como cadena inyectable
  color.js       Parseo de color, composición alfa, luminancia y regla de decisión
  content.js     Análisis de la página, aplicación y observador de cambios
  background.js  Service worker: atajo de teclado y distintivo del icono
  popup.*        Interfaz de control
tools/
  test_color.js      Pruebas de src/color.js (node tools/test_color.js)
  test_ciclo.js      Regresión del ciclo de vida (node tools/test_ciclo.js)
  generar_iconos.py  Regenera los PNG de icons/
```

`test_ciclo.js` monta un DOM mínimo y ejecuta el content script de verdad. Cubre
un fallo concreto que conviene no repetir: `activar()` se llama por primera vez
en `document_start`, cuando aún no hay `<body>`, así que ni el escaneo de zonas
oscuras ni el `MutationObserver` podían arrancar ahí; y si el análisis posterior
**confirmaba** el estado que ya había, `activar()` no se volvía a llamar y las
zonas oscuras no se marcaban nunca. Por eso los efectos que necesitan `<body>`
viven en `asegurarEfectos()`, que es idempotente y se invoca también tras
`DOMContentLoaded`.

## Limitaciones conocidas

- **Logos e iconos negros sobre fondo transparente** en `<img>` pueden quedar
  negro sobre negro. Es el punto débil clásico del enfoque por filtro: un PNG
  con transparencia no se distingue de una foto sin leer sus píxeles. Para
  iconos con `background-image` ya se mitiga por tamaño (ver arriba).
- **`position: fixed`**: aplicar un `filter` al elemento raíz crea un contexto
  de apilamiento, y algunos elementos fijos pueden desplazarse al hacer scroll.
- **Webs con modo oscuro propio**: si tu sistema está en claro pero la web tiene
  su propio tema oscuro, se invierte igualmente y el resultado es peor que su
  tema nativo. Forzar `prefers-color-scheme` por pestaña requeriría la Debugger
  API.
- Chrome no permite inyectar en `chrome://`, la Chrome Web Store ni el visor de
  PDF; ahí la extensión no hace nada.

## Siguientes pasos posibles

- Detectar iconos oscuros sobre transparente leyendo sus píxeles en un canvas
  fuera de pantalla, y contra-invertir solo esos.
- Modo de reescritura de CSSOM para los sitios donde el filtro no convence.
- Correcciones por sitio (una lista de selectores a preservar por dominio).
