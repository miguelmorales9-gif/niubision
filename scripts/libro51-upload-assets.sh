#!/usr/bin/env bash
# Sube los 5 archivos de NiuBision: 51 Programas al KV STUDIO.
# Quedan privados: solo se sirven por /api/libro51/download con el token de una compra pagada.
# Verifica tamaño y SHA-256 (SHA256SUMS.txt) ANTES de subir. Solo escribe claves nuevas asset:libro51:*.
#
# Uso:
#   bash scripts/libro51-upload-assets.sh --preview [/ruta/libro51-launch]          # KV de vista previa "niubision-stripe-preview"
#   bash scripts/libro51-upload-assets.sh --namespace <id> [/ruta/libro51-launch]
#   bash scripts/libro51-upload-assets.sh --production --confirmo-produccion [/ruta] # KV de producción "niubision-studio" (solo con OK de Miguel)
#   Añadir --dry-run para solo verificar sin subir. Añadir --verify para releer cada clave y comparar su SHA-256.
set -euo pipefail
TARGET=""; NS=""; DRY=0; VERIFY=0; CONFIRM=0; BASE="/workspace/libro51-launch"
while [ $# -gt 0 ]; do
  case "$1" in
    --preview) TARGET=preview ;;
    --production) TARGET=production ;;
    --confirmo-produccion) CONFIRM=1 ;;
    --namespace) shift; NS="${1:-}"; TARGET=namespace ;;
    --dry-run) DRY=1 ;;
    --verify) VERIFY=1 ;;
    -*) echo "Opción desconocida: $1" >&2; exit 1 ;;
    *) BASE="$1" ;;
  esac
  shift
done
PREVIEW_NS="34da9d56b72e431688339c0ea37fc5ef"   # niubision-stripe-preview
PROD_NS="ced5c36d5b1b4d35a8d522a78d9e448e"      # niubision-studio (producción)
case "$TARGET" in
  preview) NS="$PREVIEW_NS" ;;
  production) NS="$PROD_NS"; [ "$CONFIRM" = 1 ] || { echo "Producción requiere --confirmo-produccion (y el OK de Miguel)." >&2; exit 1; } ;;
  namespace) [ -n "$NS" ] || { echo "--namespace necesita un id" >&2; exit 1; }
             if [ "$NS" = "$PROD_NS" ] && [ "$CONFIRM" != 1 ]; then echo "Ese namespace es producción: requiere --confirmo-produccion." >&2; exit 1; fi ;;
  "") [ "$DRY" = 1 ] || { echo "Indique el destino: --preview | --namespace <id> | --production --confirmo-produccion" >&2; exit 1; } ;;
  *) echo "Indique el destino: --preview | --namespace <id> | --production --confirmo-produccion" >&2; exit 1 ;;
esac
export WRANGLER_CACHE_DIR="${WRANGLER_CACHE_DIR:-/workspace/.wrangler-cache-eng}"

# clave KV | ruta relativa | bytes esperados | sha256 esperado
ITEMS=(
  "asset:libro51:completo.zip|bundle/NiuBision-51-Programas-Completo.zip|18947708|09737e52af846b02d6f99e4f1c39bf839a50dcb7d73a768cc5bd245ae84043fd"
  "asset:libro51:carta.pdf|bundle/NiuBision-51-Programas.pdf|13963969|ad111a3bc295d103d8e2fbfe2e8b2c1f2f14a85097590f3eeca5618db0f3754a"
  "asset:libro51:movil.pdf|bundle/NiuBision-51-Programas-movil.pdf|7590723|e387cf48e1553c8dc6d44115a63a9d6cece2ce44b2ccaca88ebe042187dfb0d9"
  "asset:libro51:app.html|bundle/NiuBision-51-Programas-app.html|3383749|e64967635eb178256538b48750b670ad632834d9216925836030d4bf624959b4"
  "asset:libro51:tracker.xlsx|bonus/NiuBision-Registro-Sobrecarga-Progresiva.xlsx|24799|d3453be0554aa58cfa1c1af87a79290d430f0553249147e0ca2a33d231f574e2"
)
SUMS="$BASE/bundle/SHA256SUMS.txt"
KV_LIMIT=26214400
for it in "${ITEMS[@]}"; do
  IFS='|' read -r key rel size sha <<< "$it"
  f="$BASE/$rel"
  [ -f "$f" ] || { echo "Falta $f" >&2; exit 1; }
  got_size="$(wc -c < "$f")"; got_sha="$(sha256sum "$f" | cut -d' ' -f1)"
  [ "$got_size" = "$size" ] || { echo "$rel: tamaño $got_size, se esperaba $size" >&2; exit 1; }
  [ "$got_sha" = "$sha" ] || { echo "$rel: SHA-256 no coincide" >&2; exit 1; }
  [ "$got_size" -lt "$KV_LIMIT" ] || { echo "$rel supera el límite de 25 MiB de KV" >&2; exit 1; }
  if [ -f "$SUMS" ]; then grep -q "^$sha " "$SUMS" || { echo "$rel: su SHA-256 no está en SHA256SUMS.txt" >&2; exit 1; }; fi
  case "$rel" in *.pdf) head -c 5 "$f" | grep -q '%PDF-' || { echo "$rel no es un PDF" >&2; exit 1; } ;; esac
  case "$rel" in *.zip|*.xlsx) head -c 2 "$f" | grep -q 'PK' || { echo "$rel no es un ZIP" >&2; exit 1; } ;; esac
  echo "OK $rel ($got_size bytes, sha256 ${sha:0:12}…)"
done
echo "Los 5 archivos verificados."
[ "$DRY" = 1 ] && { echo "--dry-run: no se subió nada."; exit 0; }

cd "$(dirname "$0")/../cloud"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
for it in "${ITEMS[@]}"; do
  IFS='|' read -r key rel size sha <<< "$it"
  npx wrangler kv key put --namespace-id "$NS" --remote "$key" --path "$BASE/$rel"
  if [ "$VERIFY" = 1 ]; then
    npx wrangler kv key get --namespace-id "$NS" --remote "$key" > "$TMP/got" 2>/dev/null || npx wrangler kv key get --namespace-id "$NS" --remote "$key" --text > "$TMP/got"
    vs="$(wc -c < "$TMP/got")"; vh="$(sha256sum "$TMP/got" | cut -d' ' -f1)"
    # wrangler puede añadir un salto de línea al imprimir; se acepta solo si el contenido sin él coincide.
    if [ "$vh" != "$sha" ]; then vs2=$((vs-1)); vh2="$(head -c "$vs2" "$TMP/got" | sha256sum | cut -d' ' -f1)"; fi
    if [ "$vh" = "$sha" ]; then echo "VERIFICADO $key ($vs bytes)"; elif [ "${vh2:-}" = "$sha" ]; then echo "VERIFICADO $key ($vs2 bytes)"; else echo "FALLO verificación $key (bytes $vs)" >&2; exit 1; fi
  fi
done
echo "Archivos de NiuBision: 51 Programas cargados en KV $NS."
