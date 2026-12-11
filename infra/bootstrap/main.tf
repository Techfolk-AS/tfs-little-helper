terraform {
  required_version = ">= 1.7, < 2.0"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "8.12.0"
    }
  }
  backend "gcs" {}
}

provider "google" {
  project                         = var.project_id
  add_terraform_attribution_label = false
}

variable "project_id" { type = string }
variable "region" {
  type    = string
  default = "europe-north1"
}
variable "state_bucket" { type = string }
variable "github_repository" { type = string }
variable "github_repository_id" { type = string }
variable "github_owner_id" { type = string }

resource "google_project_service" "auth" {
  for_each = toset([
    "iam.googleapis.com", "sts.googleapis.com", "cloudresourcemanager.googleapis.com", "serviceusage.googleapis.com",
  ])
  service            = each.key
  disable_on_destroy = false
}

resource "google_service_account" "deployer" {
  account_id   = "ventilation-deployer"
  display_name = "GitHub production deployment"
  depends_on   = [google_project_service.auth]
}

resource "google_iam_workload_identity_pool" "github" {
  workload_identity_pool_id = "ventilation-github"
  display_name              = "Ventilation GitHub Actions"
  depends_on                = [google_project_service.auth]
}

resource "google_iam_workload_identity_pool_provider" "github" {
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "production"

  attribute_mapping = {
    "google.subject"                = "assertion.sub"
    "attribute.repository_id"       = "assertion.repository_id"
    "attribute.repository_owner_id" = "assertion.repository_owner_id"
    "attribute.ref"                 = "assertion.ref"
    "attribute.environment"         = "assertion.environment"
    "attribute.workflow_ref"        = "assertion.workflow_ref"
    "attribute.event_name"          = "assertion.event_name"
  }
  attribute_condition = join(" && ", [
    "assertion.repository_id == '${var.github_repository_id}'",
    "assertion.repository_owner_id == '${var.github_owner_id}'",
    "assertion.ref == 'refs/heads/main'",
    "assertion.environment == 'production'",
    "assertion.workflow_ref == '${var.github_repository}/.github/workflows/ventilation-checks.yml@refs/heads/main'",
    "assertion.event_name in ['push', 'workflow_dispatch']",
  ])

  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

resource "google_service_account_iam_member" "github" {
  service_account_id = google_service_account.deployer.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.repository_id/${var.github_repository_id}"
}

# The deployment identity manages the application stack, not its own federation
# or service-account keys. Secret payloads are deliberately excluded.
resource "google_project_iam_custom_role" "deployment" {
  role_id = "ventilationDeployment"
  title   = "Ventilation infrastructure deployment"
  permissions = [
    "resourcemanager.projects.get", "resourcemanager.projects.getIamPolicy", "resourcemanager.projects.setIamPolicy",
    "serviceusage.services.get", "serviceusage.services.list", "serviceusage.services.enable", "serviceusage.services.use", "serviceusage.operations.get",
    "iam.serviceAccounts.get", "iam.serviceAccounts.list", "iam.serviceAccounts.create", "iam.serviceAccounts.update", "iam.serviceAccounts.delete",
    "iam.serviceAccounts.getIamPolicy", "iam.serviceAccounts.setIamPolicy", "iam.serviceAccounts.actAs",
    "run.jobs.get", "run.jobs.list", "run.jobs.create", "run.jobs.update", "run.jobs.delete", "run.jobs.getIamPolicy", "run.jobs.setIamPolicy", "run.operations.get",
    "cloudscheduler.jobs.get", "cloudscheduler.jobs.list", "cloudscheduler.jobs.create", "cloudscheduler.jobs.update", "cloudscheduler.jobs.delete", "cloudscheduler.jobs.pause", "cloudscheduler.jobs.enable",
    "datastore.databases.get", "datastore.databases.getMetadata", "datastore.databases.list", "datastore.databases.create", "datastore.databases.update", "datastore.databases.delete", "datastore.operations.get",
    "artifactregistry.repositories.get", "artifactregistry.repositories.list", "artifactregistry.repositories.create", "artifactregistry.repositories.update", "artifactregistry.repositories.delete",
    "logging.logMetrics.get", "logging.logMetrics.list", "logging.logMetrics.create", "logging.logMetrics.update", "logging.logMetrics.delete",
    "monitoring.alertPolicies.get", "monitoring.alertPolicies.list", "monitoring.alertPolicies.create", "monitoring.alertPolicies.update", "monitoring.alertPolicies.delete",
    "monitoring.notificationChannels.get", "monitoring.notificationChannels.list", "monitoring.notificationChannels.create", "monitoring.notificationChannels.update", "monitoring.notificationChannels.delete",
    "secretmanager.secrets.get", "secretmanager.secrets.create", "secretmanager.secrets.update", "secretmanager.secrets.delete", "secretmanager.secrets.getIamPolicy", "secretmanager.secrets.setIamPolicy",
    "storage.buckets.get", "storage.buckets.create", "storage.buckets.update", "storage.buckets.delete", "storage.buckets.getIamPolicy", "storage.buckets.setIamPolicy",
  ]
}

resource "google_project_iam_member" "deployment" {
  project = var.project_id
  role    = google_project_iam_custom_role.deployment.name
  member  = google_service_account.deployer.member
}

resource "google_storage_bucket_iam_member" "state" {
  bucket = var.state_bucket
  role   = "roles/storage.objectAdmin"
  member = google_service_account.deployer.member
}

resource "google_artifact_registry_repository_iam_member" "images" {
  project    = var.project_id
  location   = var.region
  repository = "ventilation"
  role       = "roles/artifactregistry.writer"
  member     = google_service_account.deployer.member
}

output "workload_identity_provider" {
  value = google_iam_workload_identity_pool_provider.github.name
}

output "service_account" {
  value = google_service_account.deployer.email
}
