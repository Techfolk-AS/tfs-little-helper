locals {
  job_name = "ventilation-reminders"
  apis = toset([
    "run.googleapis.com", "cloudscheduler.googleapis.com", "artifactregistry.googleapis.com",
    "secretmanager.googleapis.com", "iamcredentials.googleapis.com", "cloudbuild.googleapis.com",
    "firestore.googleapis.com", "monitoring.googleapis.com", "logging.googleapis.com", "storage.googleapis.com",
  ])
}

resource "google_project_service" "api" {
  for_each           = local.apis
  service            = each.key
  disable_on_destroy = false
}

resource "google_storage_bucket" "state" {
  name                        = var.state_bucket
  location                    = var.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"

  versioning {
    enabled = true
  }

  lifecycle {
    prevent_destroy = true
  }
}

resource "google_service_account" "runner" {
  account_id   = "ventilation-runner"
  display_name = "Ventilation reminder runner"
}

resource "google_service_account" "scheduler" {
  account_id   = "ventilation-scheduler"
  display_name = "Ventilation scheduler invoker"
}

resource "google_firestore_database" "bookings" {
  name                        = "(default)"
  location_id                 = var.region
  type                        = "FIRESTORE_NATIVE"
  concurrency_mode            = "PESSIMISTIC"
  app_engine_integration_mode = "DISABLED"
  deletion_policy             = "PREVENT"

  lifecycle {
    prevent_destroy = true
  }

  depends_on = [google_project_service.api]
}

resource "google_artifact_registry_repository" "runner" {
  location      = var.region
  repository_id = "ventilation"
  format        = "DOCKER"

  lifecycle {
    prevent_destroy = true
  }

  depends_on = [google_project_service.api]
}

resource "google_secret_manager_secret" "slack" {
  secret_id = var.slack_secret

  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }

  lifecycle {
    prevent_destroy = true
  }

  depends_on = [google_project_service.api]
}

# Manage individual grants so existing project/account permissions are preserved.
resource "google_project_iam_member" "firestore" {
  project = var.project_id
  role    = "roles/datastore.user"
  member  = google_service_account.runner.member
}

resource "google_secret_manager_secret_iam_member" "slack" {
  secret_id = google_secret_manager_secret.slack.id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.runner.member
}

resource "google_service_account_iam_member" "calendar" {
  service_account_id = "projects/${var.project_id}/serviceAccounts/${var.calendar_service_account}"
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = google_service_account.runner.member
}

resource "google_cloud_run_v2_job" "runner" {
  for_each            = toset(["live", "test"])
  name                = each.key == "live" ? local.job_name : "${local.job_name}-test"
  location            = var.region
  deletion_protection = true

  template {
    task_count  = 1
    parallelism = 1

    template {
      service_account       = google_service_account.runner.email
      timeout               = "600s"
      max_retries           = 0
      execution_environment = "EXECUTION_ENVIRONMENT_GEN2"

      containers {
        image = var.image

        resources {
          limits = { cpu = "1", memory = "512Mi" }
        }

        dynamic "env" {
          for_each = concat(var.runner_environment, [
            { name = "RUN_MODE", value = each.key == "test" ? "test" : (var.active ? "live" : "dry-run") },
            ], each.key == "test" ? [
            { name = "TEST_FIXTURE", value = "true" },
            { name = "TEST_NAMESPACE", value = "test-smoke" },
          ] : [])
          content {
            name  = env.value.name
            value = env.value.value
          }
        }

        env {
          name = "SLACK_BOT_TOKEN"
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.slack.secret_id
              version = "latest"
            }
          }
        }
      }
    }
  }

  depends_on = [
    google_project_service.api, google_project_iam_member.firestore,
    google_secret_manager_secret_iam_member.slack, google_service_account_iam_member.calendar,
  ]

  lifecycle {
    ignore_changes = [client, client_version]
  }
}

resource "google_cloud_run_v2_job_iam_member" "scheduler" {
  location = var.region
  name     = google_cloud_run_v2_job.runner["live"].name
  role     = "roles/run.invoker"
  member   = google_service_account.scheduler.member
}

resource "google_cloud_scheduler_job" "daily" {
  name             = "ventilation-daily"
  region           = var.scheduler_region
  schedule         = var.schedule
  time_zone        = var.time_zone
  paused           = !var.active
  attempt_deadline = "60s"

  retry_config {
    retry_count          = 3
    min_backoff_duration = "30s"
    max_backoff_duration = "300s"
    max_doublings        = 5
    max_retry_duration   = "0s"
  }

  http_target {
    http_method = "POST"
    uri         = "https://run.googleapis.com/v2/${google_cloud_run_v2_job.runner["live"].id}:run"
    body        = base64encode("{}")
    headers     = { "Content-Type" = "application/json" }

    oauth_token {
      service_account_email = google_service_account.scheduler.email
      scope                 = "https://www.googleapis.com/auth/cloud-platform"
    }
  }

  depends_on = [google_cloud_run_v2_job_iam_member.scheduler]
}
