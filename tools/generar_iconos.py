#!/usr/bin/env python3
"""Genera los iconos PNG de Nocturne sin dependencias externas.

El dibujo es una luna creciente: un círculo al que se le resta otro desplazado.
Se renderiza con supermuestreo 4x4 para conseguir bordes suaves.

    python3 tools/generar_iconos.py
"""

import math
import struct
import zlib
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
DESTINO = RAIZ / "icons"
TAMANOS = (16, 32, 48, 128)

# Ámbar cálido; es el mismo acento que usa el popup.
COLOR = (240, 180, 41)

MUESTRAS = 4  # supermuestreo por eje


def cobertura(px, py, tamano):
    """Fracción del píxel (0..1) cubierta por la luna."""
    radio_luna = 0.44 * tamano
    centro_luna = (0.50 * tamano, 0.50 * tamano)
    radio_mordida = 0.38 * tamano
    centro_mordida = (0.70 * tamano, 0.33 * tamano)

    aciertos = 0
    for sy in range(MUESTRAS):
        for sx in range(MUESTRAS):
            x = px + (sx + 0.5) / MUESTRAS
            y = py + (sy + 0.5) / MUESTRAS
            dentro = math.dist((x, y), centro_luna) <= radio_luna
            fuera_mordida = math.dist((x, y), centro_mordida) > radio_mordida
            if dentro and fuera_mordida:
                aciertos += 1
    return aciertos / (MUESTRAS * MUESTRAS)


def construir_png(tamano):
    r, g, b = COLOR
    filas = bytearray()
    for py in range(tamano):
        filas.append(0)  # tipo de filtro PNG: ninguno
        for px in range(tamano):
            alfa = round(cobertura(px, py, tamano) * 255)
            filas.extend((r, g, b, alfa))

    def fragmento(tipo, datos):
        cuerpo = tipo + datos
        return (
            struct.pack(">I", len(datos))
            + cuerpo
            + struct.pack(">I", zlib.crc32(cuerpo) & 0xFFFFFFFF)
        )

    cabecera = struct.pack(">IIBBBBB", tamano, tamano, 8, 6, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + fragmento(b"IHDR", cabecera)
        + fragmento(b"IDAT", zlib.compress(bytes(filas), 9))
        + fragmento(b"IEND", b"")
    )


def main():
    DESTINO.mkdir(parents=True, exist_ok=True)
    for tamano in TAMANOS:
        ruta = DESTINO / f"icon{tamano}.png"
        ruta.write_bytes(construir_png(tamano))
        print(f"  {ruta.relative_to(RAIZ)}  ({ruta.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
