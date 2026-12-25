# Meta Ads en /libro/ (solo medición)

Producto: **NiuBision: 51 Programas · Edición Maestra** — $32.34 USD ($29 + IVU 11.5 %), pago único. Nada de precio, texto, diseño ni flujo de compra cambia.

## Navegador (Meta Pixel `1375176789691059`, solo en `web/libro/index.html`)
| Evento | Cuándo | event_id |
|---|---|---|
| PageView | carga de /libro/ (un solo `fbq('init')` + PageView) | — |
| ViewContent | carga de /libro/ (no en el regreso de Stripe) | `vc.<uuid>` (también a `POST /api/libro51/event`) |
| InitiateCheckout | clic en "Comprar ahora", antes de ir a Stripe | `ic.<uuid>` (viaja a `POST /api/libro51/checkout`) |
| WhatsAppClick (custom) | clic en cualquier enlace wa.me (ATH Móvil / PayPal) | — (no es Purchase ni InitiateCheckout) |
| Purchase | solo cuando `GET /api/libro51/order` responde 200 con `purchase` (orden pagada y verificada con Stripe) | ID de la sesión de Checkout `cs_...`; guardia en localStorage/sessionStorage `nb_l51_purchase:<cs_...>` |

UTMs (`utm_source/medium/campaign/content/term`) y `fbclid` se guardan al llegar (`nb_l51_attr`, sessionStorage + localStorage, 30 días, último toque) y se mandan al checkout.

## Stripe Checkout (cloud/libro51.js)
- `client_reference_id`: slug `source-medium-campaign-content-term` (a-z 0-9 - _, máx. 200; `directo` sin UTMs).
- `metadata` y `payment_intent_data.metadata`: `product: "51-programas-edicion-maestra"`, `kind: "libro51"` (clave que usan webhook, entrega y reembolso) + UTMs.
- Las cookies `_fbp/_fbc`, IP y User-Agent **no** van a Stripe: se guardan en KV `metacapi:ctx:<cs_...>` (8 días) para el Purchase del webhook.

## Conversions API (cloud/metacapi.js, Worker niubision-api)
- ViewContent, InitiateCheckout y Purchase con el mismo event_id del Pixel (deduplicación). Envío en segundo plano (`ctx.waitUntil`); nunca demora ni rompe checkout/webhook.
- Purchase: una vez por sesión (guardia KV `metacapi:purchase:<cs_...>`), desde el webhook firmado o la verificación directa con Stripe. Datos del cliente hasheados SHA-256 (em, ph, fn, ln, zp, country).
- Compras de Stripe en modo prueba y eventos del Worker de vista previa solo se mandan con `META_TEST_EVENT_CODE`.

Variables del Worker:
- `META_CAPI_TOKEN` (secreto, Events Manager). Sin él, CAPI es no-op.
- `META_TEST_EVENT_CODE` (opcional, Test Events). **Quitarlo en producción** (`wrangler secret delete META_TEST_EVENT_CODE`).
- `META_PIXEL_ID` (opcional, por defecto 1375176789691059), `META_GRAPH_VERSION` (opcional, por defecto v27.0).
