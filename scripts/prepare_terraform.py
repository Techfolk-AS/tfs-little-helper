#!/usr/bin/env python3
"""Adopt the deployed runner using private variables, import blocks and a GCS backend."""
import argparse
import json
import os
import pathlib
import subprocess
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--config', default=str(ROOT / '.local/runner-env.json'))
args = parser.parse_args()
config = json.loads(pathlib.Path(args.config).read_text())
if 'SLACK_BOT_TOKEN' in config:
    raise SystemExit('Remove SLACK_BOT_TOKEN from configuration; use Secret Manager.')
project = config['PROJECT_ID']
region = config.get('REGION', 'europe-north1')
scheduler_region = config.get('SCHEDULER_REGION', 'europe-west1')
secret = config.get('SLACK_BOT_TOKEN_SECRET', 'ventilation-slack-bot-token')
bucket = f'{project}-ventilation-tfstate'


def gcloud(*command):
    result = subprocess.run(['gcloud', *command, f'--project={project}', '--format=json', '--quiet'],
                            capture_output=True, text=True, check=True)
    return json.loads(result.stdout) if result.stdout.strip() else None


def private_json(path, value):
    # Truncate only after opening with private permissions, including existing files.
    fd = os.open(path, os.O_WRONLY | os.O_CREAT, 0o600)
    with os.fdopen(fd, 'w') as output:
        os.fchmod(output.fileno(), 0o600)
        output.truncate(0)
        json.dump(value, output, ensure_ascii=False, indent=2)
        output.write('\n')


job = gcloud('run', 'jobs', 'describe', 'ventilation-reminders', f'--region={region}')
container = job['spec']['template']['spec']['template']['spec']['containers'][0]
environment = container.get('env', [])
controls = {'RUN_MODE', 'TEST_NOW', 'PREVIEW_VARIANTS', 'FIXTURE_FILE', 'TEST_FIXTURE', 'TEST_NAMESPACE', 'SLACK_BOT_TOKEN'}
settings = [item for item in environment if item['name'] not in controls]
if any('value' not in item for item in settings):
    raise SystemExit('Unexpected secret reference in application settings; configure it explicitly.')
active = next(item['value'] for item in environment if item['name'] == 'RUN_MODE') == 'live'
schedule = gcloud('scheduler', 'jobs', 'describe', 'ventilation-daily', f'--location={scheduler_region}')
if (schedule['state'] == 'ENABLED') != active:
    raise SystemExit('Scheduler and RUN_MODE differ; resolve their intended active state first.')

token = subprocess.check_output(['gcloud', 'auth', 'print-access-token', f'--project={project}'], text=True).strip()


def monitoring(path):
    request = urllib.request.Request('https://monitoring.googleapis.com/v3/' + path,
                                     headers={'Authorization': 'Bearer ' + token})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


policies = monitoring(f'projects/{project}/alertPolicies').get('alertPolicies', [])
failure = next(item for item in policies if item['displayName'] == 'Ventilasjon: feil i daglig kjøring')
missing = next(item for item in policies if any('conditionPrometheusQueryLanguage' in c for c in item['conditions'])
               and item['displayName'].startswith('Ventilasjon:'))
channel = monitoring(failure['notificationChannels'][0])
if channel['type'] != 'email':
    raise SystemExit('Expected the existing email notification channel.')

probe = subprocess.run(['gcloud', 'storage', 'buckets', 'describe', f'gs://{bucket}',
                        f'--project={project}', '--format=json'], capture_output=True, text=True)
if probe.returncode:
    if '404' not in probe.stderr and 'not exist' not in probe.stderr:
        raise SystemExit(probe.stderr)
    gcloud('storage', 'buckets', 'create', f'gs://{bucket}', f'--location={region}',
           '--uniform-bucket-level-access', '--public-access-prevention')
    gcloud('storage', 'buckets', 'update', f'gs://{bucket}', '--versioning')
else:
    request = urllib.request.Request('https://storage.googleapis.com/storage/v1/b/' + bucket,
                                     headers={'Authorization': 'Bearer ' + token})
    with urllib.request.urlopen(request, timeout=30) as response:
        existing_bucket = json.load(response)
    project_number = str(gcloud('projects', 'describe', project)['projectNumber'])
    if str(existing_bucket['projectNumber']) != project_number:
        raise SystemExit('State bucket belongs to a different project.')

infra = ROOT / 'infra'
variables = {
    'project_id': project, 'region': region, 'scheduler_region': scheduler_region,
    'state_bucket': bucket, 'image': container['image'], 'runner_environment': settings,
    'calendar_service_account': config['CALENDAR_SERVICE_ACCOUNT'], 'slack_secret': secret,
    'notification_email': channel['labels']['email_address'], 'active': active,
}
private_json(infra / 'private.auto.tfvars.json', variables)
backend = infra / 'backend.hcl'
backend.write_text(f'bucket = "{bucket}"\nprefix = "ventilation/terraform"\n')
backend.chmod(0o600)

runner = f'serviceAccount:ventilation-runner@{project}.iam.gserviceaccount.com'
scheduler = f'serviceAccount:ventilation-scheduler@{project}.iam.gserviceaccount.com'
job_id = f'projects/{project}/locations/{region}/jobs/ventilation-reminders'
secret_id = f'projects/{project}/secrets/{secret}'
calendar_id = f'projects/{project}/serviceAccounts/{config["CALENDAR_SERVICE_ACCOUNT"]}'
imports = {
    'google_storage_bucket.state': bucket,
    'google_service_account.runner': f'projects/{project}/serviceAccounts/ventilation-runner@{project}.iam.gserviceaccount.com',
    'google_service_account.scheduler': f'projects/{project}/serviceAccounts/ventilation-scheduler@{project}.iam.gserviceaccount.com',
    'google_firestore_database.bookings': f'projects/{project}/databases/(default)',
    'google_artifact_registry_repository.runner': f'projects/{project}/locations/{region}/repositories/ventilation',
    'google_secret_manager_secret.slack': secret_id,
    'google_project_iam_member.firestore': f'{project} roles/datastore.user {runner}',
    'google_secret_manager_secret_iam_member.slack': f'{secret_id} roles/secretmanager.secretAccessor {runner}',
    'google_service_account_iam_member.calendar': f'{calendar_id} roles/iam.serviceAccountTokenCreator {runner}',
    'google_cloud_run_v2_job.runner["live"]': job_id,
    'google_cloud_run_v2_job.runner["test"]': job_id + '-test',
    'google_cloud_run_v2_job_iam_member.scheduler': f'{job_id} roles/run.invoker {scheduler}',
    'google_cloud_scheduler_job.daily': schedule['name'],
    'google_monitoring_notification_channel.operator': channel['name'],
    'google_logging_metric.success': f'{project} ventilation_success',
    'google_monitoring_alert_policy.failure': failure['name'],
    'google_monitoring_alert_policy.missing': missing['name'],
}
enabled_apis = {item['config']['name'] for item in gcloud('services', 'list', '--enabled')}
for api in ['run', 'cloudscheduler', 'artifactregistry', 'secretmanager', 'iamcredentials',
            'cloudbuild', 'firestore', 'monitoring', 'logging', 'storage']:
    if f'{api}.googleapis.com' in enabled_apis:
        imports[f'google_project_service.api["{api}.googleapis.com"]'] = f'{project}/{api}.googleapis.com'
private_json(infra / 'imports.auto.tf.json', {'import': [{'to': address, 'id': identifier} for address, identifier in imports.items()]})
print('Prepared private Terraform variables, imports and versioned GCS backend. Existing jobs were only read.')
