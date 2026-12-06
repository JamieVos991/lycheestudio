# Facturen (Cloudflare Worker)

Stuurt op de 1e van elke maand automatisch een PDF-factuur naar elke actieve klant,
via Resend, met een kopie (BCC) naar `KOPIE`. Lukt een factuur niet, dan krijg je een
mail en wordt hij op de 2e en 3e opnieuw geprobeerd. Een factuur gaat nooit twee keer.

Factuurnummers lopen per jaar door: `2026-0001`, `2026-0002`, ...

## Eerste keer instellen

1. `lychees.studio` is al geverifieerd in Resend (zie `worker/README.md`), dus `facturen@lychees.studio` werkt meteen.
2. Kopieer `src/klanten.voorbeeld.js` naar `src/klanten.js` en vul je bedrijfsgegevens (KvK, btw-nummer, IBAN) en klanten in.
   `klanten.js` staat niet in git.

Daarna vanuit deze map:

```sh
npm install
npx wrangler login
npx wrangler kv namespace create FACTUREN   # zet de id die je krijgt in wrangler.toml
npx wrangler secret put RESEND_API_KEY
npx wrangler deploy
```

## Klanten wijzigen

Pas `src/klanten.js` aan en draai `npx wrangler deploy`. Een klant tijdelijk niet factureren: `actief: false`.
Verander de `id` van een klant niet meer na de eerste factuur.

## Voorbeeld bekijken

Lokaal, zonder iets te versturen:

```sh
npx wrangler dev --var VOORBEELD:aan
```

Open `http://localhost:8787/voorbeeld?klant=<id>` voor de PDF.
