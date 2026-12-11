# GitHub-utrulling: engangsoppsett

Dette Terraform-oppsettet oppretter en egen deployment-servicekonto, Workload Identity Federation fra GitHub og tilgang til appens infrastruktur, state og containerregister. Det bruker samme private GCS-bucket som appen, med separat prefix `ventilation/bootstrap`. Den vanlige pipeline kjører bare app-oppsettet i `infra/`.

Appens state-bucket, Artifact Registry og IAM Credentials API må finnes fra før. Fyll ut en git-ignorert `terraform.tfvars` eller `private.auto.tfvars.json` med eksempelverdiene fra `terraform.tfvars.example`, samt `region` hvis den avviker fra `europe-north1`. Repository- og eier-ID hentes med `gh api repos/<owner>/<repo>` fra `id` og `owner.id`. Skriv en git-ignorert `backend.hcl`:

```hcl
bucket = "<project>-ventilation-tfstate"
prefix = "ventilation/bootstrap"
```

Kjør med en Google-identitet som kan forvalte IAM og Workload Identity Federation:

```sh
terraform -chdir=infra/bootstrap init -backend-config=backend.hcl
terraform -chdir=infra/bootstrap plan -out=../../.local/bootstrap.tfplan
terraform -chdir=infra/bootstrap apply ../../.local/bootstrap.tfplan
```

Deployment-kontoens egendefinerte rolle gir Terraform de konkrete kontrollplan-tilgangene app-oppsettet krever. Den får også objekttilgang til state-bucketen og skrivetilgang til det konkrete containerregisteret. Rollen omfatter ikke lesing av Secret Manager-payloads, servicekontonøkler eller forvaltning av federeringen. Den må kunne oppdatere prosjektets IAM-policy fordi app-oppsettet forvalter Firestore-tilgangen.

Opprett GitHub-miljøet `production` med custom deployment branch policy som bare tillater branchen `main`. Ingen required reviewers er nødvendig for automatisk utrulling ved merge. Providerens claim-regler begrenser også tilgang til `main`, akkurat denne arbeidsflytfilen, `production` og push/manuell kjøring. Pull requests får ikke produksjonstilgang.

Legg disse hemmelighetene i miljøet fra repository-roten:

```sh
python3 -m json.tool --compact infra/private.auto.tfvars.json | gh secret set TFVARS_JSON --env production
terraform -chdir=infra/bootstrap output -raw workload_identity_provider | gh secret set GCP_WORKLOAD_IDENTITY_PROVIDER --env production
terraform -chdir=infra/bootstrap output -raw service_account | gh secret set GCP_DEPLOY_SERVICE_ACCOUNT --env production
```

`TFVARS_JSON` bruker samme format som appens private Terraform-konfigurasjon. Den skal ikke inneholde Slack-tokenet. Konfigurer også `active` eksplisitt til ønsket driftsmodus. Pipeline bygger en ny container og overstyrer `image` med digest før plan/apply; den starter ikke Cloud Run-jobbene manuelt.

Etter at arbeidsflyten er merget til `main`, kan en utrulling startes ved merge eller med:

```sh
gh workflow run ventilation-checks.yml --ref main
```

Ved flytting eller navneendring av repositoryet må providerens konfigurasjon oppdateres her først. Privat konfigurasjon og backend-filer skal aldri sjekkes inn.
