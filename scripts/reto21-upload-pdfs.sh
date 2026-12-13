#!/usr/bin/env bash
# Sube los PDF del Reto 21 días al KV STUDIO del Worker niubision-api.
# Quedan privados: solo se sirven por /api/reto21/download con el token de una compra pagada.
# Uso: bash scripts/reto21-upload-pdfs.sh /ruta/reto-21-dias-guia.pdf /ruta/reto-21-dias-tracker.pdf
set -euo pipefail
[ $# -eq 2 ] || { echo "Uso: $0 guia.pdf tracker.pdf" >&2; exit 1; }
g="$(realpath "$1")"; t="$(realpath "$2")"
for f in "$g" "$t"; do head -c 5 "$f" | grep -q '%PDF-' || { echo "$f no es un PDF" >&2; exit 1; }; done
cd "$(dirname "$0")/../cloud"
npx wrangler kv key put --binding STUDIO --remote "asset:reto21:guia.pdf" --path "$g"
npx wrangler kv key put --binding STUDIO --remote "asset:reto21:tracker.pdf" --path "$t"
echo "PDF del Reto 21 días cargados en KV (guía $(wc -c < "$g") bytes, tracker $(wc -c < "$t") bytes)."
