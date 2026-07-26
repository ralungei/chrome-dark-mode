<h1 align="center">Nocturne</h1>

<p align="center">
  <strong>Automatic dark mode for Chrome that doesn't break websites.</strong>
</p>

<p align="center">
  <img src="icons/icon128.png" width="72" height="72" alt="">
</p>

<p align="center">
  <a href="https://github.com/ralungei/nocturne/actions/workflows/tests.yml"><img src="https://github.com/ralungei/nocturne/actions/workflows/tests.yml/badge.svg" alt="tests"></a>
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT License">
  <img src="https://img.shields.io/badge/manifest-v3-brightgreen" alt="Manifest V3">
  <img src="https://img.shields.io/badge/size-24%20KB-lightgrey" alt="24 KB">
  <img src="https://img.shields.io/badge/network%20requests-none-success" alt="No network requests">
</p>

<p align="center">
  <img src="docs/img/before-after.png" width="100%" alt="The same page without and with Nocturne: the dark navigation bar and footer keep their colour, the illustration keeps its own, and the body turns off-black.">
</p>

---

Nocturne turns on dark mode for the websites that need it — and only those.

It isn't a filter that inverts everything blindly. Before touching anything it
**measures the page**: it samples the colour actually being painted on screen,
computes its relative luminance, and only acts if the page is genuinely light.
If a site already ships its own dark theme, Nocturne leaves it alone.

## Why another dark mode extension

Most lightweight ones apply a blanket CSS inversion. That single decision is
what produces the failures everyone recognises:

| Typical blanket-inversion behaviour | Nocturne |
|---|---|
| Dark navigation bars invert → they turn beige | Detected and kept in their original colour |
| Fullscreen video shows as a negative | Left untouched |
| Cookie banners break the light/dark detection | Ignored; the page underneath is measured |
| Pure white text on pure black | `#191919` background, `#e6e6e6` text |
| White flash while the page loads | Styles are injected before first paint |
| Inline SVG illustrations come out inverted | Recognised as artwork and left in colour |

The comparison above isn't a mockup: both panels render the same markup, and the
right one has the extension's real stylesheet applied. Reproduce it yourself by
opening [`docs/demo.html`](docs/demo.html).

## Install

**From the Chrome Web Store** — _coming soon._

**From source**

```bash
git clone git@github.com:ralungei/nocturne.git
```

Then open `chrome://extensions`, enable **Developer mode**, click **Load
unpacked** and select the folder.

## Privacy

Nocturne needs access to the pages you visit — to know whether a page is light
it has to read its colours, and to darken it it has to apply styles. That is a
lot of trust to ask for, so everything below is verifiable in the source:

- **No network requests.** No `fetch`, no `XMLHttpRequest`, no `WebSocket`, no
  `sendBeacon`. The extension talks to no server, ever.
- **No remote or dynamic code.** No `eval`, no `new Function`, no
  `importScripts`. Everything that runs is in the package.
- **No external URLs** anywhere in the codebase.
- **Two permissions** beyond site access: `storage` and `scripting`.
- **Nothing is collected, stored or transmitted.** Your preferences live in
  `chrome.storage.local`, on your machine.
- No accounts, no sign-up, no ads, no analytics.

Verify it yourself:

```bash
grep -rE "fetch\(|XMLHttpRequest|WebSocket|sendBeacon" src/   # no matches
grep -rE "\beval\(|new Function|importScripts" src/           # no matches
```

## How it works

A short version:

1. **Point sampling.** A 5×4 grid over the viewport. At each point,
   `elementsFromPoint()` gives the element stack and their `background-color`
   is composited top-down, respecting alpha.
2. **Relative luminance** (WCAG 2.x) per sample, then the **median** — not the
   mean, so a coloured header can't drag the result.
3. **Text colour**, averaged over up to 80 visible text nodes, weighted by
   length. It breaks the tie in the ambiguous 0.35–0.62 band, because *text
   darker than its background* is the signature of a light document.
4. **Dark regions** — navigation bars, footers, coloured buttons — are detected
   and counter-inverted so they keep their original colour.

The whole analysis costs ~6 ms on a 1500-element page.

📖 **[Full technical write-up →](docs/como-funciona.md)** — the filter maths,
why `brightness()` goes *before* `invert()`, the top-layer problem with
fullscreen, and the known limitations. In Spanish.

## Development

No dependencies, no build step. The tests run on plain Node:

```bash
node tools/test_color.js   # colour parsing, alpha compositing, decision rule
node tools/test_ciclo.js   # lifecycle regressions, on a minimal fake DOM
```

`tools/test_ciclo.js` covers two bugs worth never repeating: effects that need
`<body>` silently never starting, and consent-banner overlays hijacking the
detection. Both are documented in the technical write-up.

```bash
python3 tools/generar_iconos.py   # regenerate the PNG icons, no dependencies
```

## Known limitations

- Black logos on transparent backgrounds can end up dark-on-dark. Telling a
  transparent PNG from a photo requires reading its pixels.
- `filter` on the root element creates a stacking context, so some
  `position: fixed` elements may shift while scrolling.
- Sites with their own dark theme are still inverted if your OS is set to
  light. Forcing `prefers-color-scheme` per tab would need the Debugger API.
- Chrome doesn't allow injection into `chrome://` pages, the Web Store, or the
  built-in PDF viewer.

## License

[MIT](LICENSE)
