# Plan: daglige påminnelser om ventilasjon i Klubbhuset

Dato: 11. desember 2026. Runner, vedvarende lagring og Google Cloud-oppsett er implementert. Se [README](../README.md) for gjeldende utrulling og drift.

## Avtalt oppførsel

- Send DM til ansvarlig for **alle** bookinger av **KG31-2-Klubbhus (50)**.
- Forklar i meldingen at ventilasjon må bestilles **i helgene, uansett klokkeslett**, og **utenfor kl. 07.00–17.00 på hverdager**.
- Be arrangøren kontakte Helén Dyb eller Christoffer Jahren, med faktiske Slack-omtaler, minst to dager før.
- Arrangøren reagerer med **:bufo-ok:** når beskjed om bestilling er gitt, eller behovet er vurdert og ekstra ventilasjon ikke trengs.
- Send en første melding og deretter maksimalt én påminnelse per booking per norsk kalenderdag. Roter mellom tre påminnelsestekster.
- En :bufo-ok: på **hvilken som helst tidligere melding om samme booking** stopper alle videre påminnelser.
- Alle meldinger skal være på norsk og bruke arbeidsområdets egendefinerte emojier.
- I meldingene omtales ressursen som **Klubbhuset**.
- Planlagt kjøring skjer kl. 09.00 mandag–fredag; helgebookinger er fortsatt med i oppslagene.

Ordinær arbeidstid er 07.00–17.00 på hverdager. Hele helgen krever bestilt ventilasjon. Dette er informasjon til arrangøren; jobben sender påminnelser for alle bookinger.

## Funn som påvirker løsningen

Ressurskalenderen til Klubbhuset må være kilden til bookingene. I oppslaget 11. desember, med 60 dagers horisont, hadde ressurskalenderen fire bookinger som ikke lå i «Techfolk events». Å lese bare felleskalenderen ville derfor oversett de aktuelle bookingene.

Tre av de fire bookingene var heldagsbookinger. Jobben skal vise dato og be om faktiske klokkeslett, uten å fremstille kalenderens midnattgrenser som ønsket ventilasjonstid.

Felleskalenderen kan stå som arrangør, og en felleskonto kan stå som oppretter. Slike adresser identifiserer ikke nødvendigvis personen som skal få en DM.

Den eksisterende Slack-appen **Techfolks lille hjelper** brukes som avsender. Nødvendige scopes er lagt til, bot-tokenet ligger i Secret Manager, og runneren kontrollerer botens bruker-ID før utsending.

Det eksisterende Google Cloud-prosjektet for Klubbhuset brukes med aktiv fakturering. Cloud Run, Cloud Scheduler, Artifact Registry, Secret Manager og Firestore er klargjort. Bruk eksplisitt prosjektvalg i alle kommandoer. Kalenderen leses med den eksisterende Workspace-delegeringen; direkte deling til den nye servicekontoen ble avvist.

Repositoryet er offentlig. Kalender-ID-er, personenes Slack-ID-er, prosjektkonfigurasjon, private meldingslenker og hemmeligheter holdes utenfor de versjonerte planfilene.

## Anbefalt oppsett

| Del | Valg | Formål |
| --- | --- | --- |
| Planlegging | Cloud Scheduler i `europe-west1`, `0 9 * * 1-5`, `Europe/Oslo` | Kjøring mandag–fredag kl. 09.00 med norsk sommer-/vintertid; Scheduler er ikke tilgjengelig i Finland |
| Kjøring | Cloud Run Job, én task, i `europe-north1` | Kortvarig jobb uten en permanent webserver |
| Implementering | TypeScript, pnpm, Google- og Slack-klienter | Et lite program med tydelige grensesnitt for kalender, lagring og Slack |
| Tilstand | Firestore Native, regional database | Varig lagring av bookinger, meldinger, utsendinger og bekreftelser |
| Hemmeligheter | Secret Manager | Slack-token og eventuell kalender-OAuth-konfigurasjon |
| Drift | Cloud Logging og Cloud Monitoring | Feilvarsler, kjørehistorikk og varsel om uteblitt vellykket kjøring |

Cloud Scheduler kaller Cloud Run Jobs sitt `:run`-endepunkt med OAuth fra en separat servicekonto som har `roles/run.invoker` på jobben. Kjørekontoen får tilgang til Firestore og de konkrete hemmelighetene den bruker. Dette følger [Googles oppsett for planlagte Cloud Run-jobber](https://docs.cloud.google.com/run/docs/execute/jobs-on-schedule).

## Kalenderlesing og ansvarlig person

1. Les den konfigurerte ressurskalenderen fra nå til 60 dager frem i tid, med full paginering, `singleEvents=true`, `showDeleted=false` og `timeZone=Europe/Oslo`.
2. Behold aktive bookinger hvor ressursen har akseptert invitasjonen. Avslåtte, ubekreftede og kansellerte ressursinvitasjoner utløser ikke ordinære påminnelser. Uklar bookingstatus registreres for oppfølging.
3. Ressursens eksakte kalenderadresse er identiteten. Tekst som «Klubbhus» i tittel eller sted er ikke tilstrekkelig.
4. Bruk personlig `organizer.email` som ansvarlig. Når arrangøren er en delt kalender, prøv en personlig `creator.email`.
5. Slå opp personen i Slack med `users.lookupByEmail`. Håndter e-postaliaser med eksplisitt konfigurasjon.
6. Hvis begge feltene viser felleskontoer, personen er ekstern eller ingen aktiv Slack-bruker finnes, lagre `needs_owner` og vis saken i en samlet operatøroversikt. En eksplisitt eieroverstyring kan løse saken ved neste kjøring.
7. Nye DMer sendes bare for fremtidige starter. Ved starttidspunktet avsluttes vanlig påminning. Heldagsbookinger behandles som aktuelle gjennom den oppgitte datoen, siden faktisk start er ukjent.
8. Avstem tidligere registrerte, ubekreftede bookinger som mangler i vinduet med et direkte event-oppslag. Skill mellom slettet hendelse, fjernet ressurs, flytting utenfor horisonten og API-/tilgangsfeil.

API-et støtter ekspansjon av gjentakelser og avgrensning av vinduet. Hent alle sider før en manglende booking behandles som et mulig avvik. Se [Calendar events.list](https://developers.google.com/workspace/calendar/api/v3/reference/events/list).

Hver forekomst i en gjentakende serie behandles selvstendig. Bruk en hash av ressurskalender-ID og event-ID som nøkkel. `recurringEventId` og `originalStartTime` lagres for å kjenne igjen forekomsten ved flytting; `iCalUID` alene identifiserer ikke én forekomst. Heldagsslutt er eksklusiv. Se [Calendar event-feltene](https://developers.google.com/workspace/calendar/api/v3/reference/events).

## Tilstand og daglig flyt

Lagre ett dokument per forekomst. Alle sendte meldingsreferanser ligger i dokumentets `messages`-array. Live- og testkjøringer har separate navnerom under `ventilation/{namespace}`.

| Dokument | Viktige felt |
| --- | --- |
| `bookings/{bookingKey}` | siste eventdata, ansvarlig person, status, `acknowledgedAt`, `ackMessageTs`, `lastSentLocalDate`, alle meldingsreferanser og eventuell `pending`-utsending |
| `messages` i bookingdokumentet | DM-kanal, meldingens `ts` som streng, mottaker, variant og lokal dato |
| `pending` i bookingdokumentet | deterministisk booking-/dato-nøkkel, kanal, mottaker, variant og reservasjonstid; lagres i en transaksjon før sending |
| `runs/{runId}` | start/slutt, lest/sendt/bekreftet/feilet, kjøremodus |
| `locks/runner` | kjøringens ID og låseutløp |

Eieroverstyringer settes med `OWNER_OVERRIDES_JSON` i privat miljøkonfigurasjon.

Daglig behandling:

1. Ta en tidsbegrenset kjørelås i Firestore. Scheduler-retries og manuelle kjøringer må kunne overlappe uten å gi doble utsendinger.
2. Les og avstem kalenderen, og oppdater registrerte bookinger.
3. For hver ubekreftet booking med sendte meldinger: hent reaksjoner på **alle** lagrede meldingstidsstempler, fra eldste til nyeste. Stopp lesingen så snart en gyldig bekreftelse er funnet.
4. Ved :bufo-ok: i arrangørens private samtale: lagre bekreftelsen varig og send ingen ny melding. Botten skal ikke selv legge til denne reaksjonen.
5. Hvis en nødvendig reaksjonssjekk feiler, utsett ny utsending for den bookingen. En lesefeil skal ikke tolkes som manglende bekreftelse.
6. Hvis bookingen fortsatt er aktiv, ubekreftet og ikke har fått melding denne lokale dagen: reserver en utsending og send første melding eller neste variant.
7. Lagre Slack-kanal og meldingens `ts`, og oppdater dagens utsending først etter et bekreftet Slack-resultat.
8. Fullfør kjøresammendraget. Feil for én booking skal ikke stoppe behandlingen av resten.

[Slack reactions.get](https://docs.slack.dev/reference/methods/reactions.get/) krever `reactions:read` og gir reaksjonsnavn, antall og brukere. Sjekk nøyaktig `bufo-ok`, uten kolon. Ikke baser bekreftelse på at botten har lagt til en emoji. Dersom en melding er slettet, behandles det som et avvik og ikke som en bekreftelse.

Bekreftelsen gjelder den konkrete forekomsten og forblir lagret selv om reaksjonen senere fjernes eller tittel/tid redigeres. Andre forekomster i samme serie må bekreftes separat. Meldingsreferanser og bekreftelse beholdes også når en booking midlertidig flyttes utenfor horisonten eller mister ressursen, slik at en senere tilbakeføring ikke starter på nytt.

Hvis ansvarlig endres før bekreftelse, send neste melding til ny ansvarlig og behold historikken for forekomsten. Tidligere meldinger om samme booking sjekkes fortsatt.

## Beskyttelse mot doble meldinger

Firestore-transaksjoner sikrer én reservasjon per booking per norsk dato. Slack og Firestore kan likevel ikke oppdateres i én felles transaksjon: en prosess kan stoppe etter at Slack har sendt meldingen, før resultatet er lagret.

Bruk derfor en deterministisk `sendId` som også sendes som Slack-metadata med kun en ugjennomsiktig ID. Ved et uavklart utsendingsresultat leses botens aktuelle DM-historikk og metadata før ny utsending vurderes. Finnes meldingen, lagres dens kanal og `ts`, og reaksjoner sjekkes på vanlig måte. Uavklarte tilfeller markeres `uncertain` og varsles, fremfor blind gjentakelse.

Bekreft under integrasjonstesten at appen kan skrive og lese metadata. Se [chat.postMessage](https://docs.slack.dev/reference/methods/chat.postMessage/) og [conversations.history](https://docs.slack.dev/reference/methods/conversations.history/). Håndter paginering og `Retry-After`, og gjenbruk én historikklesing per DM når flere utsendinger må avstemmes.

## Tilganger og konfigurasjon

- Kalender: gi kjørekontoen lesetilgang til ressurskalenderens hendelsesdetaljer, hvis Workspace-policyen tillater direkte deling til servicekonto. Verifiser tilgang med den faktiske kjøreidentiteten.
- Hvis policyen hindrer dette: bruk en dedikert Workspace-konto med kalenderlesing og en OAuth refresh token i Secret Manager. Ikke gjør domenedelegasjon til standardvalget. API-nøkkelen i dagens eksempelkonfigurasjon gir ikke alene tilgang til private hendelser.
- Slack: `chat:write`, `im:write`, `users:read.email`, `reactions:read` og `im:history` for utsendingsavstemming. Eventuell emoji-validering via API krever `emoji:read`. Verifiser eksisterende apps scopes og reinstallasjon ved behov.
- Mottakeroppslag bruker [users.lookupByEmail](https://docs.slack.dev/reference/methods/users.lookupByEmail/); opprettelse av privat samtale bruker [conversations.open](https://docs.slack.dev/reference/methods/conversations.open/).
- Hemmeligheter legges inn via en sikker lokal mekanisme. GitHub Actions-hemmeligheter kan ikke brukes som kilde for å lese tokenverdien tilbake.
- Kalenderlesing bruker en egnet lesescope, se [Calendar API scopes](https://developers.google.com/workspace/calendar/api/auth).

Foreslåtte konfigurasjonsfelt:

```text
PROJECT_ID
REGION=europe-north1
RESOURCE_CALENDAR_ID
LOOKAHEAD_DAYS=60
TIME_ZONE=Europe/Oslo
HELEN_SLACK_ID
CHRISTOFFER_SLACK_ID
RUN_MODE=dry-run|test|live
TEST_RECIPIENT_SLACK_ID
SLACK_BOT_TOKEN_SECRET
CALENDAR_AUTH_MODE=service-account|oauth
```

## Meldinger og prøver

Tekstmalene ligger i [klubbhus-ventilation-messages.json](./klubbhus-ventilation-messages.json): én første melding og tre roterende påminnelser. Alle fire ble sendt privat til Christoffer 11. desember og oppdatert med regelen om helger og bruk utenfor 07.00–17.00 på hverdager. Prøvene viser tekstene; integrasjonstesten i utrullingsplanen verifiserer den automatiske meldingsflyten.

De verifiserte emojiene er :bufo-wave:, :bufo-ack:, :bufo-all-good:, :bufo-alarma: og :bufo-ok:. Kontaktpersoner blir Slack-omtaler med konfigurerte bruker-ID-er. Produksjonsmeldingen får også en tydelig kalenderlenke.

Render `event_when` med norsk dato og faktisk start/slutt i Europe/Oslo. Ved flere dager vises begge datoene. Bruk `all_day_time_note` ved heldagsbooking og `unknown_end_time_note` ved ukjent sluttid. Bruk `late_booking_note` når det er mindre enn to dager til en kjent start. Slå sammen tomme linjer, og escape kalendertekst før den settes inn i Slack-markup, slik at kalenderinnhold ikke kan skape utilsiktede omtaler.

`:bufo-ok:` betyr at behovet er håndtert av arrangøren. Den er ikke dokumentasjon på at ventilasjonen faktisk er bestilt eller aktivert.

## Implementering og utrulling

1. **Program og vedvarende tilstand.** Legg til TypeScript-prosjekt med pnpm, kalenderadapter, Slack-adapter, Firestore-lagring og render av de vedlagte tekstmalene. Implementer daglig deduplisering, reaksjonssjekk av hele meldingshistorikken og avstemming av endrede bookinger.
2. **Målrettede tester.** Bruk syntetiske kalender-/Slack-data til reglene nedenfor. Test transaksjoner og samtidige kjøringer mot et isolert testnavnerom i den faktiske Firestore-databasen.
3. **Cloud-oppsett.** Terraform forvalter API-er, database, separate servicekontoer, IAM, Secret Manager-beholder, Artifact Registry, Cloud Run, Scheduler og varsler. Eksisterende ressurser importeres; state ligger i en privat GCS-bucket med versjonering. Bygg container og legg tokenverdien direkte i Secret Manager separat. Se [Terraform-veiledningen](../infra/README.md).
4. **Tørrkjøring.** Kjør med ekte kalenderlesing og rapporter kandidatene uten utsending eller endring av produksjonens bekreftelser. Verifiser riktig ansvarlig og heldagstekst.
5. **Privat integrasjonstest.** Bruk egen testtilstand og tvungen testmottaker Christoffer. Prøv første melding og alle tre varianter fra den faktiske Slack-botten. Reager på en eldre testmelding, og kjør igjen for å kontrollere at den bookingen stoppes. Kontroller også krasj-/retry-avstemming og at to samtidige kjøringer sender én melding.
6. **Sett i drift.** Opprett Scheduler-jobben pauset, bekreft tilganger og meldingsflyt, sett `RUN_MODE=live` og aktiver den daglige planen. Logg én første live-kjøring og antall behandlete bookinger.
7. **Drift.** Varsle om mislykkede/uteblitte kjøringer, ukjent eier, manglende Slack-tilgang og usikre utsendinger. Samle gjentatte eieravvik i én operatøroversikt. Pause Scheduler ved behov for stopp.

Sentrale tester før aktivering:

- Første kjøring sender én melding; ny kjøring samme lokale dag sender ingen.
- Neste dag uten bekreftelse sender neste variant, med korrekt rotasjon.
- :bufo-ok: på første eller en vilkårlig eldre påminnelse stopper nye meldinger, også etter omstart.
- En annen emoji, lesefeil eller slettet melding blir ikke tolket som bekreftelse.
- Gjentakelser har separate bekreftelser, også etter flytting av én forekomst.
- Avlyst hendelse, fjernet ressurs og flytting ut/inn av horisonten avstemmes uten tap av historikk.
- Heldag, flerdagersbooking, ukjent sluttid, datoovergang og sommer-/vintertid vises riktig.
- Personlig arrangør, delt kalender, felleskonto, ekstern eier og deaktivert Slack-bruker håndteres eksplisitt.
- Rate limiting, delvis API-feil og krasj mellom Slack-sending og Firestore-lagring gir ingen blind dobbelsending.
- Testkjøring kan bare sende til konfigurert testmottaker og kan ikke endre produksjonsbekreftelser.
