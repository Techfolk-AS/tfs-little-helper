# Google Cloud med Terraform

Terraform forvalter påminnelsestjenesten i et eksisterende GCP-prosjekt. Prosjektet, fakturering og eksisterende kalender-servicekonto med Workspace-delegering opprettes ikke av dette oppsettet. Andre ressurser og IAM-medlemmer i prosjektet beholdes.

Krever Terraform 1.7+ (verifisert med 1.13.5), gcloud og Google Application Default Credentials med tilgang til prosjektet. Google-provider er låst i `.terraform.lock.hcl`. Bruk `gcloud auth application-default login` hvis nødvendig.

## Eksisterende utrulling

Dette er en engangsmigrering. Kjør fra repository-roten med den eksisterende private `.local/runner-env.json` tilgjengelig:

```sh
python3 scripts/prepare_terraform.py
terraform -chdir=infra init -backend-config=backend.hcl
terraform -chdir=infra plan -out=../.local/adopt.tfplan
terraform -chdir=infra apply ../.local/adopt.tfplan
```

Klargjøringsscriptet leser eksisterende jobber og varsler, oppretter en privat state-bucket med versjonering ved behov og skriver tre git-ignorerte filer i `infra/`: `private.auto.tfvars.json`, `backend.hcl` og `imports.auto.tf.json`. Scriptet leser ikke bot-tokenet eller endrer de kjørende jobbene. Det bruker eksisterende driftsmodus og container-image. Kjør det bare ved førstegangsadopsjon; senere endringer gjøres i Terraform-konfigurasjonen.

Gjennomgå importplanen før apply, spesielt ved bytte av prosjekt. Importene knytter eksisterende ressurser til state. Databasen, registeret, hemmelighetsbeholderen og state-bucketen er beskyttet mot sletting. Cloud Run-jobbene har også Terraform-slettebeskyttelse.

Etter vellykket import kan `infra/imports.auto.tf.json` fjernes. State ligger i GCS under `ventilation/terraform`, med låsing for samtidige endringer. Bucketen inneholder privat konfigurasjon i state; gi bare driftsansvarlige tilgang. Tokenverdier forvaltes direkte i Secret Manager og legges aldri i Terraform-variabler eller secret-version-ressurser.

## Endringer og nye containere

Endre standardverdier i `variables.tf`, eller overstyr dem i `private.auto.tfvars.json`: `schedule`, `time_zone`, `active`, `image`, `region`, `scheduler_region` og `runner_environment`. Ved endring av tidspunkt eller ukedager må også fraværsvarselet i `missed-run.promql` tilpasses. `TIME_ZONE` i runnerens miljø bestemmer datoer og daglig deduplisering, og bør følge `time_zone`.

```sh
terraform -chdir=infra plan -out=../.local/change.tfplan
terraform -chdir=infra apply ../.local/change.tfplan
terraform -chdir=infra plan -detailed-exitcode
```

Den siste kommandoen gir exitkode 0 når konfigurasjonen samsvarer med utrullingen. Oppdater `image` etter at en ny container er bygget; bruk gjerne digest fra Artifact Registry:

```sh
gcloud builds submit --project=<project> --region=europe-north1 \
  --tag=europe-north1-docker.pkg.dev/<project>/ventilation/runner:<version>
```

Terraform apply starter ingen Cloud Run-kjøring og sender ingen prøvemeldinger. Kjør testjobben separat som beskrevet i hoved-README. `active = false` pauser planen, deaktiverer varsler og setter produksjonsjobben i dry-run. En midlertidig pause med gcloud er mulig; neste Terraform apply avstemmer den mot `active`.

## Nytt miljø

Kopier `terraform.tfvars.example` til en git-ignorert `terraform.tfvars`. Fyll inn eksisterende prosjekt, kalender-servicekonto, appinnstillinger, operatøradresse og et verifisert image. Opprett en privat GCS-bucket med uniform tilgang, public access prevention og versjonering, og skriv `backend.hcl`:

```hcl
bucket = "<project>-ventilation-tfstate"
prefix = "ventilation/terraform"
```

Kjør init, og opprett først Artifact Registry og hemmelighetsbeholderen med `terraform apply -target=google_artifact_registry_repository.runner -target=google_secret_manager_secret.slack`. Legg bot-tokenet direkte i Secret Manager med `gcloud secrets versions add --data-file`, og bygg containeren til registeret. Kjør deretter en full plan/apply med `active = false`. Gjennomfør kalender-/Slack-testene før aktivering. Workspace-delegeringen må autoriseres separat i administrasjonen.
