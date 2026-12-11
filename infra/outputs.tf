output "project_id" {
  value = var.project_id
}

output "schedule" {
  value = "${var.schedule} (${var.time_zone})"
}

output "scheduler_name" {
  value = google_cloud_scheduler_job.daily.id
}

output "state_bucket" {
  value = google_storage_bucket.state.name
}
