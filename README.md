# Techfolks lille hjelper

Ventilasjonspåminnelser for bookinger av Klubbhuset. En Cloud Run Job leser ressurskalenderen 60 dager fremover og sender norske DMer fra den eksisterende Slack-botten. Cloud Scheduler kjører jobben kl. **09.00 Europe/Oslo mandag–fredag**. Helgebookinger er fortsatt med; det sendes ikke automatiske påminnelser på lørdag eller søndag.

Alle bookinger får påminnelse. Meldingen forklarer at ventilasjon må bestilles i helgene og utenfor 07.00–17.00 på hverdager. Første melding følges av tre roterende påminnelsestekster. En **:bufo-ok:** på en hvilken som helst tidligere melding om bookingen stopper videre påminnelser. Firestore lagrer bekreftelsen varig per forekomst.

## Utvikling

Krever Node.js 26 og pnpm. Kjør `pnpm install --frozen-lockfile`, `pnpm check` og `pnpm build`. Tekstmalene ligger i [meldingsfilen](docs/klubbhus-ventilation-messages.json).

Kopier `.env.example` til `.env` for lokal utvikling. Google-klientene bruker Application Default Credentials. Lokalt kan `NODE_EXTRA_CA_CERTS` peke på en nødvendig bedrifts-CA; TLS-kontroll skal være aktiv. Kjør `pnpm dev` for tørrkjøring. Bot-tokenet skal aldri sjekkes inn.

## Google Cloud og Slack

- Opprett hemmeligheten `ventilation-slack-bot-token` i Secret Manager med tokenet til **Techfolks lille hjelper**. Bruk `gcloud secrets create` / `versions add` med `--data-file`, slik at verdien ikke havner i shellhistorikken.
- Slack-appen trenger `chat:write`, `im:write`, `users:read`, `users:read.email`, `reactions:read` og `im:history`. Installer appen på nytt etter endring av scopes.
- Sett `EXPECTED_SLACK_BOT_USER_ID` til den verifiserte botbrukeren. Runneren avviser personlige tokens og en annen bots token. Avsendernavnet kommer fra den eksisterende appen.
- Kalenderen kan deles direkte med kalender-servicekontoen, med lesetilgang. En kortvarig token med `calendar.events.readonly` hentes via IAM impersonation.
- Alternativt kan en allerede godkjent Workspace-delegering brukes ved å sette `CALENDAR_SUBJECT`. `CALENDAR_SCOPE` må være en scope denne delegeringen faktisk tillater. Det eksisterende oppsettet bruker `https://www.googleapis.com/auth/calendar`; runnerens kalenderadapter utfører bare GET-kall. En privat nøkkelfil er ikke nødvendig. Kjørekontoens Token Creator-tilgang gjelder den konkrete kalender-servicekontoen.

Opprett en **privat**, git-ignorert `.local/runner-env.json` med feltene fra `.env.example`, uten `SLACK_BOT_TOKEN`. Sett også `TEST_RECIPIENT_SLACK_ID` til operatørens bruker-ID. Prosjekt, kalender-ID, bruker-ID-er og delegert konto holdes i denne filen.

Infrastrukturen forvaltes med [Terraform](infra/README.md): API-er, servicekontoer, avgrensede IAM-tilganger, Firestore, Artifact Registry, Secret Manager, to Cloud Run-jobber, Scheduler og varsler. Ressursene er samlet i det eksisterende GCP-prosjektet for Klubbhuset. Kalender-servicekontoen og Workspace-delegeringen finnes fra før. Kjøring og lagring bruker `europe-north1`; Scheduler bruker `europe-west1`, fordi Scheduler ikke er tilgjengelig i Finland.

Ved merge til `main` validerer GitHub Actions kode og Terraform, bygger runner-containeren, publiserer den i Artifact Registry og kjører Terraform apply med det nye imagets digest. Produksjon og test får samme image. Utrullinger kjøres én om gangen, og arbeidsflyten kan også startes manuelt fra `main`. [Engangsoppsettet](infra/bootstrap/README.md) knytter GitHub-miljøet `production` til en egen Google Cloud-identitet med kortvarige credentials.

Terraform bruker en privat GCS-backend med versjonering og låsing. Hemmelighetsverdier legges inn direkte i Secret Manager; Terraform forvalter bare beholderen og tilgangen. Privat konfigurasjon, import-ID-er og state skal ikke sjekkes inn. De tidligere deploy- og monitoring-scriptene er erstattet av Terraform.

Kjør testjobben med `gcloud run jobs execute ventilation-reminders-test --region=<region> --project=<project>`. Kjør den igjen samme dag for å verifisere at ingen ny melding sendes. `--update-env-vars=TEST_NOW=<RFC3339>` kan simulere neste dag i testjobben. Reager på den første testmeldingen og kjør igjen for å verifisere at en eldre melding stopper påminnelsene. `PREVIEW_VARIANTS=true` i testmodus sender de fire tekstvariantene privat. Testdatoer og fixtures avvises i live-modus.

Sett `active = false` i privat Terraform-konfigurasjon under klargjøring. Da bruker produksjonsjobben **dry-run**, Scheduler er **pauset** og driftsvarslene er deaktivert. Testjobben bruker en fiktiv booking, egen Firestore-tilstand og bare den konfigurerte testmottakeren. Når tilgang og testflyt er verifisert, sett `active = true`, gjennomgå planen og bruk `terraform apply`.

## Drift

Kjøringer logger strukturerte sammendrag med `event=run_complete`. `errors > 0` gir exitkode 1. Terraform forvalter e-postvarsler om kjøringsfeil og om ingen vellykket kjøring er registrert på 25 timer. Fraværsvarselet vurderes bare mandag–fredag fra kl. 09.00 UTC (10.00 vintertid / 11.00 sommertid i Oslo), slik at helgepausen og mandag morgen ikke gir falske varsler. En loggbasert metrikk teller vellykkede kjøringer av produksjonsjobben, inkludert utrullingens tørrkjøring. Fraværskontrollen bruker PromQL fordi vanlig metric-absence har kortere maksimumsvindu enn et døgn.

Pause daglig kjøring med `gcloud scheduler jobs pause ventilation-daily --location=<scheduler-region> --project=<project>`. Gjenoppta med `resume`. Manuell kjøring respekterer samme daglige deduplisering.

Tilstanden ligger under `ventilation/live` og `ventilation/test-*`. Hver booking lagrer alle meldingstidsstemplene, siste utsendingsdato og eventuell bekreftelse. En kjørelås varer 15 minutter; Cloud Run stopper tasken etter 10 minutter. En Firestore-transaksjon reserverer utsendingen før Slack kalles. Uavklarte utsendinger gjenfinnes i botens DM-historikk ved hjelp av en ugjennomsiktig metadata-ID. Hvis meldingen ikke kan gjenfinnes, beholdes `pending` og saken varsles i loggen. Kontroller samtalen før `pending` eventuelt nullstilles manuelt.

`needs_owner` betyr at en person ikke kunne knyttes til bookingen. Sett `OWNER_OVERRIDES_JSON` med event-ID som nøkkel og ansvarlig e-post som verdi, eller `EMAIL_ALIASES_JSON` for e-postaliaser. Felleskontoer og eksterne eiere får ikke automatisk en annen persons DM.

Bekreftelser beholdes ved endring av tid/tittel og når en booking flyttes ut/inn av horisonten. Gjentakende forekomster bekreftes hver for seg. Heldagsbookinger ber om faktiske klokkeslett. Avlyste bookinger og bookinger hvor ressursen fjernes, stopper videre påminning.
