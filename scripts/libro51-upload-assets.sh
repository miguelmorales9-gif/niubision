#!/usr/bin/env bash
# Sube los 3 archivos de NiuBision: 51 Programas · Edición Maestra (7 libros) al KV STUDIO:
# completo.zip (17 archivos), app.html y tracker.xlsx. Los PDF sueltos carta/movil (v6) ya no se sirven.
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
  "asset:libro51:completo.zip|bundle/NiuBision-51-Programas-Completo.zip|25534305|473e054270fd5581f07760e9cb71625225984b218baabe0d4dbf0339513573c0"
  "asset:libro51:app.html|bundle/NiuBision-51-Programas-app.html|3383749|e64967635eb178256538b48750b670ad632834d9216925836030d4bf624959b4"
  "asset:libro51:tracker.xlsx|bundle/NiuBision-Registro-Sobrecarga-Progresiva.xlsx|24799|d3453be0554aa58cfa1c1af87a79290d430f0553249147e0ca2a33d231f574e2"
)
SUMS="$BASE/bundle-7books/SHA256SUMS.txt"   # SHA-256 de los 17 archivos dentro del ZIP de la Edición Maestra
KV_LIMIT=26214400
for it in "${ITEMS[@]}"; do
  IFS='|' read -r key rel size sha <<< "$it"
  f="$BASE/$rel"
  [ -f "$f" ] || { echo "Falta $f" >&2; exit 1; }
  got_size="$(wc -c < "$f")"; got_sha="$(sha256sum "$f" | cut -d' ' -f1)"
  [ "$got_size" = "$size" ] || { echo "$rel: tamaño $got_size, se esperaba $size" >&2; exit 1; }
  [ "$got_sha" = "$sha" ] || { echo "$rel: SHA-256 no coincide" >&2; exit 1; }
  [ "$got_size" -lt "$KV_LIMIT" ] || { echo "$rel supera el límite de 25 MiB de KV" >&2; exit 1; }
  case "$rel" in *.zip|*.xlsx) head -c 2 "$f" | grep -q 'PK' || { echo "$rel no es un ZIP" >&2; exit 1; } ;; esac
  echo "OK $rel ($got_size bytes, sha256 ${sha:0:12}…)"
done
# El ZIP debe abrir, tener exactamente los 17 archivos de la Edición Maestra y coincidir con bundle-7books/SHA256SUMS.txt.
ZIP="$BASE/bundle/NiuBision-51-Programas-Completo.zip"
unzip -tq "$ZIP" >/dev/null || { echo "El ZIP no pasa unzip -t" >&2; exit 1; }
NZ="$(unzip -Z1 "$ZIP" | grep -vc '/$')"
[ "$NZ" = 17 ] || { echo "El ZIP tiene $NZ archivos, se esperaban 17" >&2; exit 1; }
if [ -f "$SUMS" ]; then
  ( cd "$(dirname "$SUMS")" && sha256sum -c --quiet "$(basename "$SUMS")" ) || { echo "bundle-7books no coincide con su SHA256SUMS.txt" >&2; exit 1; }
  while read -r h name; do
    zh="$(unzip -p "$ZIP" "$name" | sha256sum | cut -d' ' -f1)"
    [ "$zh" = "$h" ] || { echo "Dentro del ZIP, $name no coincide con SHA256SUMS.txt" >&2; exit 1; }
  done < "$SUMS"
  echo "ZIP verificado: 17 archivos, todos coinciden con bundle-7books/SHA256SUMS.txt."
fi
for inner in NiuBision-51-Programas-app.html NiuBision-Registro-Sobrecarga-Progresiva.xlsx; do
  loose="$BASE/bundle/$inner"
  [ "$(unzip -p "$ZIP" "$inner" | sha256sum | cut -d' ' -f1)" = "$(sha256sum "$loose" | cut -d' ' -f1)" ] || { echo "$inner dentro del ZIP no coincide con $loose" >&2; exit 1; }
done
echo "Los 3 archivos verificados."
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
echo "Archivos de NiuBision: 51 Programas (Edición Maestra) cargados en KV $NS."
