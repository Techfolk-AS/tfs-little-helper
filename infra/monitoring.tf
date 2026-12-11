locals {
  resource_filter = "resource.type=\"cloud_run_job\" AND resource.labels.job_name=\"${local.job_name}\""
}

resource "google_monitoring_notification_channel" "operator" {
  display_name = "Ventilasjon – operatør"
  type         = "email"
  enabled      = true
  labels       = { email_address = var.notification_email }

  depends_on = [google_project_service.api]
}

resource "google_logging_metric" "success" {
  name        = "ventilation_success"
  description = "Successful production-target runs, including deployment dry-runs"
  filter      = "${local.resource_filter} AND jsonPayload.event=\"run_complete\" AND jsonPayload.errors=0 AND NOT jsonPayload.locked=true"

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }

  depends_on = [google_project_service.api]
}

resource "google_monitoring_alert_policy" "failure" {
  display_name          = "Ventilasjon: feil i daglig kjøring"
  combiner              = "OR"
  enabled               = var.active
  notification_channels = [google_monitoring_notification_channel.operator.name]

  conditions {
    display_name = "Runner logged an error"
    condition_matched_log {
      filter = "${local.resource_filter} AND severity>=ERROR"
    }
  }

  alert_strategy {
    notification_rate_limit {
      period = "86400s"
    }
    auto_close = "86400s"
  }

  documentation {
    mime_type = "text/markdown"
    content   = "Ventilasjonspåminnelsene feilet. Se Cloud Run-loggene og `ventilation/live` i Firestore. Ved `pending`: kontroller botens DM før manuell nullstilling."
  }
}

resource "google_monitoring_alert_policy" "missing" {
  display_name          = "Ventilasjon: manglende vellykket hverdagskjøring"
  combiner              = "OR"
  enabled               = var.active
  notification_channels = [google_monitoring_notification_channel.operator.name]

  conditions {
    display_name = "No successful run in 25 hours, weekdays after 09:00 UTC"
    condition_prometheus_query_language {
      query               = trimspace(file("${path.module}/missed-run.promql"))
      duration            = "300s"
      evaluation_interval = "300s"
    }
  }

  documentation {
    mime_type = "text/markdown"
    content   = "Sjekk at Cloud Scheduler-jobben er aktiv og at Cloud Run-jobben fullfører uten feil. Ordinær kjøring er kl. 09.00 Europe/Oslo mandag–fredag. Fraværsvarselet sjekker siste 25 timer, bare på hverdager fra kl. 09.00 UTC (10.00 vintertid / 11.00 sommertid i Oslo), slik at helgepausen og mandag morgen ikke gir falske varsler."
  }

  depends_on = [google_logging_metric.success]
}
