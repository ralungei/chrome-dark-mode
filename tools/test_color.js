/*
 * Pruebas de src/color.js. Sin dependencias: carga el archivo real en un
 * contexto de vm (sin `document`, así que la rama del canvas queda inactiva)
 * y comprueba el parseo, la composición y la regla de decisión.
 *
 *     node tools/test_color.js
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const RAIZ = path.resolve(__dirname, '..');
const contexto = vm.createContext({ console });
vm.runInContext(fs.readFileSync(path.join(RAIZ, 'src/color.js'), 'utf8'), contexto);

const { analizarColor, componer, luminancia, decidir, BLANCO } = contexto.NocturneColor;

let ok = 0;
const fallos = [];

function comprobar(descripcion, real, esperado) {
  const iguales = JSON.stringify(real) === JSON.stringify(esperado);
  if (iguales) ok++;
  else fallos.push({ descripcion, real, esperado });
}

function casi(descripcion, real, esperado, tolerancia = 0.01) {
  if (Math.abs(real - esperado) <= tolerancia) ok++;
  else fallos.push({ descripcion, real, esperado: `${esperado} ±${tolerancia}` });
}

// --- Parseo -----------------------------------------------------------------

comprobar('rgb() simple', analizarColor('rgb(255, 255, 255)'), { r: 255, g: 255, b: 255, a: 1 });
comprobar('rgba() con alfa', analizarColor('rgba(0, 0, 0, 0.5)'), { r: 0, g: 0, b: 0, a: 0.5 });
comprobar('sintaxis de espacios', analizarColor('rgb(18 20 24 / 0.8)'), { r: 18, g: 20, b: 24, a: 0.8 });
comprobar('alfa en porcentaje', analizarColor('rgba(10, 20, 30, 50%)'), { r: 10, g: 20, b: 30, a: 0.5 });
comprobar('hex de 6', analizarColor('#1d2026'), { r: 29, g: 32, b: 38, a: 1 });
comprobar('hex de 3', analizarColor('#fff'), { r: 255, g: 255, b: 255, a: 1 });
comprobar('hex de 8 con alfa', analizarColor('#00000080'), { r: 0, g: 0, b: 0, a: 128 / 255 });
comprobar('transparent', analizarColor('transparent'), { r: 0, g: 0, b: 0, a: 0 });
comprobar('valor vacío', analizarColor(''), null);
comprobar('valor nulo', analizarColor(null), null);
comprobar('sin canvas, oklch no se resuelve', analizarColor('oklch(0.5 0.1 200)'), null);
comprobar('alfa fuera de rango se acota', analizarColor('rgba(0,0,0,3)'), { r: 0, g: 0, b: 0, a: 1 });

// --- Composición ------------------------------------------------------------

comprobar(
  'opaco sobre blanco tapa el fondo',
  componer({ r: 0, g: 0, b: 0, a: 1 }, BLANCO),
  { r: 0, g: 0, b: 0, a: 1 }
);
comprobar(
  'negro al 50% sobre blanco da gris medio',
  componer({ r: 0, g: 0, b: 0, a: 0.5 }, BLANCO),
  { r: 127.5, g: 127.5, b: 127.5, a: 1 }
);
comprobar(
  'totalmente transparente deja pasar el fondo',
  componer({ r: 0, g: 0, b: 0, a: 0 }, BLANCO),
  { r: 255, g: 255, b: 255, a: 1 }
);
comprobar(
  'dos transparentes se acumulan',
  componer({ r: 0, g: 0, b: 0, a: 0 }, { r: 0, g: 0, b: 0, a: 0 }),
  { r: 0, g: 0, b: 0, a: 0 }
);

// --- Luminancia -------------------------------------------------------------

casi('blanco = 1', luminancia({ r: 255, g: 255, b: 255 }), 1);
casi('negro = 0', luminancia({ r: 0, g: 0, b: 0 }), 0);
casi('gris 50% ≈ 0.21', luminancia({ r: 128, g: 128, b: 128 }), 0.216);
casi('el verde pesa más que el azul',
  luminancia({ r: 0, g: 255, b: 0 }) > luminancia({ r: 0, g: 0, b: 255 }) ? 1 : 0, 1);

// --- Decisión ---------------------------------------------------------------

const casos = [
  ['web blanca con texto negro', 1.0, 0.02, true],
  ['web casi blanca (#fafafa)', 0.96, 0.05, true],
  ['modo oscuro típico (#15171b)', 0.008, 0.78, false],
  ['gris oscuro (#2b2b2b)', 0.026, 0.7, false],
  ['crema tipo Wikipedia (#f8f9fa)', 0.94, 0.05, true],
  ['gris medio con texto oscuro', 0.5, 0.1, true],
  ['gris medio con texto claro', 0.5, 0.9, false],
  ['gris claro sin texto medible', 0.55, null, true],
  ['gris oscuro sin texto medible', 0.4, null, false],
  ['justo en el borde superior', 0.62, 0.9, true],
  ['justo en el borde inferior', 0.35, 0.02, false]
];

for (const [descripcion, fondo, texto, esperado] of casos) {
  comprobar(`decisión: ${descripcion}`, decidir(fondo, texto).esClara, esperado);
}

/* Un caso curioso que conviene fijar: un fondo muy claro se invierte aunque el
   texto también sea claro. Es correcto — ese texto es ilegible de partida y
   tras invertir queda oscuro sobre fondo oscuro, igual de ilegible pero sin
   deslumbrar. Lo importante es no dejar el fondo blanco. */
comprobar('fondo blanco con texto claro se invierte igualmente',
  decidir(0.98, 0.95).esClara, true);

/* Fondo NO medible: es el caso de las plataformas de vídeo, donde todo el
   fondo son imágenes y el respaldo declarado sale blanco solo porque nadie
   declaró nada. Ahí el texto es la única señal fiable. */
comprobar('fondo no medible + texto claro = oscura (atresplayer)',
  decidir(1.0, 0.88, false).esClara, false);
comprobar('fondo no medible + texto oscuro = clara (blog con foto de portada)',
  decidir(1.0, 0.08, false).esClara, true);
comprobar('fondo no medible sin texto: manda el respaldo declarado',
  decidir(1.0, null, false).esClara, true);
comprobar('fondo medido manda sobre el texto, aunque sea claro',
  decidir(0.97, 0.9, true).esClara, true);
comprobar('la razón lo deja claro en el diagnóstico',
  decidir(1.0, 0.88, false).razon, 'texto claro, fondo no medible');

// --- Resultado --------------------------------------------------------------

if (fallos.length) {
  console.error(`\n✗ ${fallos.length} fallo(s) de ${ok + fallos.length}:\n`);
  for (const f of fallos) {
    console.error(`  · ${f.descripcion}`);
    console.error(`      esperado: ${JSON.stringify(f.esperado)}`);
    console.error(`      obtenido: ${JSON.stringify(f.real)}`);
  }
  process.exit(1);
}

console.log(`✓ ${ok} comprobaciones correctas`);
