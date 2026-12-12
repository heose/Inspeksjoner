# Argus Hub – oppsett (Cloudflare, gratis)

Tar ca. 10 minutter. Gjøres i nettleser på cloudflare.com, helst på PC.

1. Opprett gratis konto på dash.cloudflare.com (ingen betalingskort).
2. **Lagring:** Storage & Databases → KV → Create namespace. Navn: `argus`.
3. **Worker:** Workers & Pages → Create → Start with Hello World → Deploy. Navn: `argus-hub`.
4. Åpne Workers → argus-hub → **Edit code**. Slett alt, lim inn hele `hub/worker.js`, trykk Deploy.
5. **Binding:** argus-hub → Settings → Bindings → Add → KV namespace. Variabelnavn: `ARGUS`. Velg `argus`. Deploy.
6. **Kode:** Settings → Variables and Secrets → Add. Type: Secret. Navn: `CODE`. Verdi: en lang, tilfeldig kode (minst 20 tegn). Deploy.
7. Kopier adressen til Worker (typisk `https://argus-hub.<navn>.workers.dev`).
8. I Argus: Innstillinger → Argus Hub. Lim inn adresse og kode, trykk **Test Hub**.
   Samme adresse og kode legges inn på alle enheter.

Kostnad: 0 kr. Gratisgrensene (100 000 kall/dag, 1 000 skrivinger/dag til KV, 1 GB) er langt over behovet.

## Trello via Hub

Hub sender Trello-kall for appen, så nye enheter ikke trenger nøkkel og token.

1. Worker → Settings → Variables and Secrets → legg til to secrets: `TRELLO_KEY` (API-nøkkelen) og `TRELLO_TOKEN` (store eller små bokstaver spiller ingen rolle).
2. Lim inn nyeste `hub/worker.js` under Edit code og Deploy.
3. I Argus: Innstillinger → Test tilkobling. Når Hub-kode er satt, brukes Hub automatisk og feltene for nøkkel og token skjules.

Hub tillater bare kallene appen trenger mot tavlen Vaktmester. Bytter du token i Trello, oppdaterer du `TRELLO_TOKEN` her.

## Hub v2: koder per bruker, innhold i Hub

**Koder per bruker (valgfritt, anbefalt)**
1. Settings → Variables and Secrets → legg til secret `CODES` med JSON, én kode per person:
   `{"henrik":"kode-til-henrik","kari":"kode-til-kari"}`. Bruk lange koder av små bokstaver og tall.
2. Legg til secret `ADMINS` med navnene som får laste opp innhold, f.eks. `henrik`.
3. Den gamle `CODE` virker fortsatt som felles administratorkode. Slett den når alle har fått sin egen.
4. Vil du stenge ute én person, fjerner du vedkommende fra `CODES`.

**Sikkerhet**
- Etter 10 gale koder fra samme adresse blir den sperret i 15 minutter.
- Loggen får navnet fra koden (`user`), ikke bare det som står i appen.

**Innhold (sjekklister, bygg, anlegg)**
- Ligger ikke lenger i appen på GitHub, men i Hub. Appen henter det etter at koden er lagt inn, og lagrer det på enheten så alt virker uten nett.
- Selve filen holdes utenfor repoet. Last opp ny versjon i Argus: Innstillinger → Last opp innholdsfil (bare administrator).
- Appen sjekker for nytt innhold ved hver synk og bytter det ut når du ikke er midt i en inspeksjon.

**Rekkefølge ved innføring**
1. Lim inn ny `worker.js` i Cloudflare og Deploy.
2. Publiser ny app (main).
3. Åpne appen på PC, legg inn adresse og administratorkode, trykk «last opp innholdsfil» og velg `content.js`.
4. Telefonene henter innholdet selv neste gang de åpnes med nett.

## Ekstern innmelding (leietakere og andre)

Åpen side: `https://argus.osebergdrift.no/melding.html` (del lenken på SMS, eller bruk QR-koden).

1. Cloudflare → Turnstile → Add widget. Hostname `argus.osebergdrift.no` (behold `heose.github.io` til overgangen er ferdig), modus Managed. Site key står i `melding.html`.
2. Worker → Variables and Secrets → secret `TURNSTILE_SECRET` (Secret key fra Turnstile).
3. Lim inn nyeste `hub/worker.js` og Deploy.
**Én side per bygg (å8):** `melding.html?b=op`, `?b=vk`, `?b=svk`. Bygget kommer fra adressen og vises som merke. Kategorier: Arbeid i eget lokale, Arbeid i fellesareal, Skade/hærverk, og for SVK også Ny adgangsbrikke. Uten `b` vises et byggvalg. Bygg og kategorier er definert i `BYGG` og `CATS` i `worker.js` (id-ene er de samme som i `SITES` i content.js). Skade/hærverk og «Haster» gir Pushover-varsel med høy prioritet og etiketten «Prioritet høy» på Trello-kortet.

**QR per lokale (å23):** `melding.html?b=op&l=Butikk%20A` velger «Arbeid i eget lokale» og fyller inn lokalet. Legg lenken inn under Del lenker og skjema i Argus og bruk Vis QR for å lage merket.

Leietakerliste per bygg (valgfri, vises som forslag i «Hvilket lokale?»), lagres i Hub og ikke i repoet. Eksempel (bytt ut koden):
`curl -X PUT "https://argus-hub.osebergdrift-2e2.workers.dev/melding/config?b=op" -H "x-argus-code: KODE" -H "content-type: application/json" -d '{"lokaler":["Butikk A","Kafé B"]}'`

4. Avsender skriver bygg eller leietaker i fritekst (ingen bygg vises på siden, så den kan brukes for flere kunder). I Argus dukker meldinger opp som «Innmeldinger» på forsiden (oppdateres ved synk, eller trykk Oppdater nå). Velg bygg, rediger tittel og trykk Godkjenn til Trello. Kortet får etikett «Ekstern melding», bilder og kontaktinfo.

Vern: robotsjekk (Turnstile), skjult felt mot roboter, maks 5 meldinger per time per avsender, maks 100 per døgn totalt, maks 3 JPEG-bilder per melding og 6 MB totalt. Meldinger og bilder slettes automatisk etter 90 dager.

## Varsel på telefonen (Pushover)

Hub sender et varsel («Ny innmelding venter på godkjenning») hver gang noen sender inn via meldingssiden. Varselet har ingen navn, telefonnummer eller tekst.

1. Installer Pushover på telefonen og opprett en konto (pushover.net). Gratis i 30 dager, deretter engangskjøp på ca. 5 USD.
2. På pushover.net: Create an Application/API Token. Navn `Argus`, ikon `icon-512.png`.
3. Worker → Variables and Secrets → secrets `PUSHOVER_USER` (User Key) og `PUSHOVER_TOKEN` (Application Token).
4. Lim inn nyeste `hub/worker.js` og Deploy.

Uten disse secretene sendes ingen varsler, og meldinger fungerer som før. Feil hos Pushover stopper aldri en innmelding.

## Del lenker og skjema

Egen side i Argus («Del lenker og skjema» på forsiden). Lenker til deling får QR (lages i appen, virker uten nett), Del og Kopier. Interne skjema får «Åpne skjema».

- Første liste ligger i innholdsfilen (`LINKS` i `content.js`, utenfor repoet). Last den opp som vanlig.
- Administrator kan endre listen direkte i appen («Rediger lenker» → Lagre). Da lagres den i Hub (`/links`), og alle får den ved neste synk. Lenker må starte med `https://`.
- Lim inn nyeste `hub/worker.js` og Deploy.


## Delte handlinger og varsel ved avvik

- **Delte handlinger:** Åpne handlinger fra fullførte inspeksjoner deles mellom alle telefoner via Hub (`PUT /act/:id`, `GET /actions`). Kladder deles ikke. Når noen krysser av en handling, ser alle det ved neste synk. Utførte handlinger ligger i Hub i 30 dager.
- **Push ved avvik:** Når en inspeksjon med avvik, eller en avviksmelding, kommer inn i Hub første gang, sendes ett Pushover-varsel, uansett hvem som melder. Oppdateringer av gamle poster og poster eldre enn to dager varsler ikke. Bruker `PUSHOVER_TOKEN` og `PUSHOVER_USER`.
- Vil flere ha varselet, lag en gruppe i Pushover og legg gruppenøkkelen i `PUSHOVER_USER`.
- Gratisgrensen for KV er 1 000 skrivinger og 1 000 list-kall per dag. Dette bruker ca. 1 skriving per handling og ett list-kall per synk.
- Lim inn hele `hub/worker.js` på nytt under Edit code og Deploy. Appen virker også mot gammel Hub, men uten delte handlinger.

## Legionellaspyling og leietakeroversikt (å25)

Mal i `hub/maler/legionellaspyling.js` (ingen private data). Lim funksjonen inn i `content.js`, legg til `legionella('leg_xx', 'Byggnavn', 'xx', ['Leietaker 1', 'Leietaker 2'])` i `TEMPLATES` og id-en i `tpls` for bygget, og last opp innholdsfilen. Halvårlig (`months: 6`).

Nye egenskaper i sjekklister (kan brukes i alle maler):
- `type: 'photo'` – punkt som er besvart når det har minst ett bilde (f.eks. termometer før spyling). `opt: true` gjør det valgfritt.
- `min` / `max` på `type: 'number'` – verdi utenfor grensen blir avvik (rødt i skjema og PDF, med «Krav: minst 65 °C»).
- Gjentatt seksjon med `nameItem: 'navn'` – overskriften viser navnet (f.eks. leietakeren) i stedet for «Leietaker 3». `names: [...]` er listen første gang; senere runder starter med leietakerne fra forrige fullførte runde.
- `overview: ['status', 'antall', ...]` – oversikt øverst i seksjonen med én rad per leietaker (status, valgte svar, avvik), og tabell i PDF. `short` på et punkt gir kort kolonnenavn. `overviewTitle` gir egen tittel.

## Connector for Claude: tolk bilder til kladder (`/mcp`)

Siden «Tolk til Argus» (en Claude-side, kilde i `tools/tolk-side.html`) tolker bilder av loggbøker, skjema og målere med Claude-abonnementet og sender kladdene til Hub gjennom en connector. Hub-koden (`x-argus-code`) ligger aldri i siden.

1. Lim inn nyeste `hub/worker.js` og Deploy.
2. Worker → Settings → Variables and Secrets → secret `MCP_KEY`: en lang, tilfeldig nøkkel (minst 24 tegn, bare bokstaver og tall).
3. claude.ai → Innstillinger → Connectors → Legg til egendefinert connector. Navn: `Argus Hub` (nøyaktig). Adresse: `https://<din-hub>/mcp/<MCP_KEY>`. Ingen innlogging.
4. Åpne siden «Tolk til Argus» i claude.ai og godkjenn connectoren og bildetolkning første gang.

Nøkkelen gir bare tilgang til fire verktøy: lese innholdsfila, liste kladder, se hvilke datoer som er registrert i en måned, og legge inn nye kladder. Den kan ikke slette, endre logg eller laste opp innhold. Lekker adressen, bytt `MCP_KEY` og oppdater connectoren. Feil nøkkel teller som feil kode (10 per 15 min sperrer adressen).
