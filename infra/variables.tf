variable "project_id" {
  description = "Existing GCP project containing the runner resources."
  type        = string
}

variable "region" {
  type    = string
  default = "europe-north1"
}

variable "scheduler_region" {
  type    = string
  default = "europe-west1"
}

variable "state_bucket" {
  description = "Private GCS bucket bootstrapped before terraform init."
  type        = string
}

variable "image" {
  description = "Verified runner container image, preferably pinned by digest."
  type        = string
}

variable "runner_environment" {
  description = "Ordered application settings from private configuration; never include token values."
  type = list(object({
    name  = string
    value = string
  }))
  sensitive = true

  validation {
    condition = !anytrue([for setting in var.runner_environment : contains([
      "SLACK_BOT_TOKEN", "RUN_MODE", "TEST_NOW", "PREVIEW_VARIANTS", "FIXTURE_FILE", "TEST_FIXTURE", "TEST_NAMESPACE"
    ], setting.name)])
    error_message = "Tokens and execution/test controls must not be part of runner_environment."
  }
}

variable "calendar_service_account" {
  description = "Existing calendar service account with Workspace authorization."
  type        = string
}

variable "slack_secret" {
  type    = string
  default = "ventilation-slack-bot-token"
}

variable "notification_email" {
  type      = string
  sensitive = true
}

variable "active" {
  description = "Enable live messages and the schedule; false pauses it and uses dry-run."
  type        = bool
  default     = false
}

variable "schedule" {
  type    = string
  default = "0 9 * * 1-5"
}

variable "time_zone" {
  type    = string
  default = "Europe/Oslo"
}
