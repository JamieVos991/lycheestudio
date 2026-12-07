# Mail-API en beheer (Cloudflare Worker)

Verstuurt het contactformulier via Resend (vervangt Formspree), regelt het inloggen voor
`/admin.html` en verstuurt elke maand automatisch de facturen. Klanten, facturen en vaste
kosten staan in een Cloudflare D1-database.

## Eerste keer instellen

1. Verifieer `lychees.studio` in Resend (Domains) met de DNS-records die Resend geeft.
2. Maak in Cloudflare een Turnstile-widget aan voor `lychees.studio`.

Daarna vanuit deze map (je plakt de sleutels zelf in de terminal):

```sh
npx wrangler login
npx wrangler secret put RESEND_API_KEY
npx wrangler secret put TURNSTILE_SECRET
npx wrangler deploy
```

## Inloggen voor /admin.html

`lychees.studio/login.html` stuurt de inlog naar `POST /login` van deze Worker en gaat daarna
naar `lychees.studio/admin.html`. De inlognaam staat in `wrangler.toml` (`ADMIN_GEBRUIKER`).
Na het wachtwoord mailt de Worker een code van 6 cijfers naar `ONTVANGER` (`POST /login/code`),
10 minuten geldig en 5 pogingen; zonder die mailbox kom je er dus niet in.
Eenmalig de twee geheimen zetten (kies een sterk wachtwoord, de sleutel is minstens 32 tekens):

```sh
npx wrangler secret put ADMIN_WACHTWOORD
npx wrangler secret put SESSIE_SLEUTEL
npx wrangler deploy
```

Een nieuwe `SESSIE_SLEUTEL` logt iedereen meteen uit.

## Facturen en vaste kosten

Eenmalig, vanuit deze map:

1. Verifieer dat `facturen@lychees.studio` mag versturen (zelfde domein in Resend, dus dat werkt al).
2. Maak de database en zet het `database_id` dat je terugkrijgt in `wrangler.toml`:

   ```sh
   npm install
   npx wrangler d1 create lychees-beheer
   npx wrangler d1 execute lychees-beheer --remote --file schema.sql
   ```

3. Vul in `wrangler.toml` de bedrijfsgegevens in die nog op `VUL IN` staan (adres, btw-id, IBAN).
   Zolang er één op `VUL IN` staat, verstuurt de Worker geen facturen en zie je een melding in de admin.
4. `npx wrangler deploy`

Daarna voeg je klanten toe in de admin, met de datum van hun eerste factuur. De cron draait elke
ochtend om 08:00 UTC: een actieve klant krijgt op die datum een factuur met PDF, en daarna elke
maand op dezelfde dag, met een kopie (BCC) naar `ONTVANGER`. Mislukt er een, dan krijg je een mail
en probeert de Worker het de volgende dag opnieuw, met hetzelfde factuurnummer.

Een database van vóór december 2026 eenmalig bijwerken, in deze volgorde: `npx wrangler d1 execute lychees-beheer --remote --file migratie-1.sql` , daarna `--file migratie-2.sql` (losse facturen) , `--file migratie-3.sql` (maandfactuur overslaan vanuit de agenda) , `--file migratie-4.sql` (betaallinks) , `--file migratie-5.sql` (betaald via Mollie) , `--file migratie-6.sql` (startdatum bij vaste kosten) , `--file migratie-7.sql` (PDF en btw bij elke factuur, inlogcodes, nummering met 3 cijfers) , `--file migratie-8.sql` (betalingsherinneringen) en `--file migratie-9.sql` (creditfacturen).

Voor eenmalig werk, zoals de oplevering van een website, maak je onder Facturen een **losse factuur**: regels met aantal, eenheid en tarief, eventueel korting en een offertedatum. Die gaat meteen naar de klant en telt mee in dezelfde nummering. Mislukt het versturen, dan verdwijnt hij weer en komt het nummer vrij.
Betaalde facturen vink je zelf af onder Facturen.

### Direct online betalen (Mollie)

Met een Mollie-account krijgt elke factuur een betaallink: in de mail en als rode knop op de PDF.
Betaalt de klant via die link, dan meldt Mollie dat aan de Worker (`/mollie`) en staat de factuur
vanzelf op betaald. Zet de sleutel uit het Mollie-dashboard (Ontwikkelaars > API-sleutels) als geheim:

    npx wrangler secret put MOLLIE_API_KEY

Begin met de `test_`-sleutel om het uit te proberen en vervang hem daarna door de `live_`-sleutel.
Zonder sleutel gaan facturen zoals altijd, alleen met het IBAN. Lukt het maken van een link een keer
niet, dan gaat de factuur gewoon zonder link de deur uit.

## Formulier omzetten

Zet in `index.html` en `en/index.html`:

- `action` van het formulier op `https://<worker-adres>/contact`
- boven de verstuurknop de Turnstile-widget:
  `<div class="cf-turnstile" data-sitekey="<sitekey>"></div>`
- bij de andere scripts: `<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>`

## Testen

Lokaal draaien met de testsleutel van Turnstile, die altijd slaagt:

```sh
npx wrangler dev --var RESEND_API_KEY:nep --var TURNSTILE_SECRET:1x0000000000000000000000000000000AA --var ONTVANGER:test@example.com
```

De controles werken dan, alleen het echte versturen mislukt.

Voor de login- en adminpagina met `npm run dev` erbij (eerst de lokale database aanmaken):

```sh
npx wrangler d1 execute lychees-beheer --local --file schema.sql
npx wrangler dev --test-scheduled --var EXTRA_HERKOMST:http://localhost:5173 --var ADMIN_WACHTWOORD:test --var SESSIE_SLEUTEL:een-lokale-sleutel-van-minstens-32-tekens
```

De maandrun lokaal starten: open `http://localhost:8787/__scheduled?cron=0+8+*+*+*`.
