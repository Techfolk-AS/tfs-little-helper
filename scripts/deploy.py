#!/usr/bin/env python3
"""Deploy from a private JSON environment file; secret values never enter that file."""
import argparse
import datetime
import json
import pathlib
import subprocess
import tempfile

parser = argparse.ArgumentParser()
parser.add_argument('--config', default='.local/runner-env.json')
parser.add_argument('--image', help='Use an existing immutable image tag or digest instead of building')
parser.add_argument('--activate', action='store_true', help='Enable live messages and resume the daily schedule')
args = parser.parse_args()
config = json.loads(pathlib.Path(args.config).read_text())
required = ['PROJECT_ID', 'RESOURCE_CALENDAR_ID', 'CALENDAR_SERVICE_ACCOUNT', 'HELEN_SLACK_ID', 'CHRISTOFFER_SLACK_ID', 'EXPECTED_SLACK_BOT_USER_ID', 'TEST_RECIPIENT_SLACK_ID']
for key in required:
    if not config.get(key):
        raise SystemExit(f'Missing {key} in private configuration')
if 'SLACK_BOT_TOKEN' in config:
    raise SystemExit('Put the bot token in Secret Manager, not the configuration file')
project = config['PROJECT_ID']
region = config.pop('REGION', 'europe-north1')
scheduler_region = config.pop('SCHEDULER_REGION', 'europe-west1')
secret = config.pop('SLACK_BOT_TOKEN_SECRET', 'ventilation-slack-bot-token')
runner = f'ventilation-runner@{project}.iam.gserviceaccount.com'
scheduler = f'ventilation-scheduler@{project}.iam.gserviceaccount.com'
job = 'ventilation-reminders'
schedule = 'ventilation-daily'


def gcloud(*command, capture=False):
    command = ['gcloud', *command, f'--project={project}', '--quiet']
    if capture:
        return subprocess.run(command, text=True, capture_output=True, check=True).stdout
    subprocess.run(command, check=True)


def exists(*command):
    return subprocess.run(['gcloud', *command, f'--project={project}', '--quiet'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0


gcloud('services', 'enable', *[f'{api}.googleapis.com' for api in ['run', 'cloudscheduler', 'artifactregistry', 'secretmanager', 'iamcredentials', 'cloudbuild', 'firestore', 'monitoring']])
for name, label in [('ventilation-runner', 'Ventilation reminder runner'), ('ventilation-scheduler', 'Ventilation scheduler invoker')]:
    if not exists('iam', 'service-accounts', 'describe', f'{name}@{project}.iam.gserviceaccount.com'):
        gcloud('iam', 'service-accounts', 'create', name, f'--display-name={label}')
if not exists('firestore', 'databases', 'describe', '--database=(default)'):
    gcloud('firestore', 'databases', 'create', '--database=(default)', f'--location={region}', '--type=firestore-native')
gcloud('secrets', 'describe', secret, '--format=value(name)')
gcloud('projects', 'add-iam-policy-binding', project, f'--member=serviceAccount:{runner}', '--role=roles/datastore.user', '--condition=None', '--format=none')
gcloud('secrets', 'add-iam-policy-binding', secret, f'--member=serviceAccount:{runner}', '--role=roles/secretmanager.secretAccessor', '--format=none')
gcloud('iam', 'service-accounts', 'add-iam-policy-binding', config['CALENDAR_SERVICE_ACCOUNT'], f'--member=serviceAccount:{runner}', '--role=roles/iam.serviceAccountTokenCreator', '--format=none')

schedule_exists = exists('scheduler', 'jobs', 'describe', schedule, f'--location={scheduler_region}')
if schedule_exists:
    gcloud('scheduler', 'jobs', 'pause', schedule, f'--location={scheduler_region}')

image = args.image
if not image:
    if not exists('artifacts', 'repositories', 'describe', 'ventilation', f'--location={region}'):
        gcloud('artifacts', 'repositories', 'create', 'ventilation', '--repository-format=docker', f'--location={region}')
    revision = subprocess.check_output(['git', 'rev-parse', '--short', 'HEAD'], text=True).strip()
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%d%H%M%S')
    image = f'{region}-docker.pkg.dev/{project}/ventilation/runner:{revision}-{stamp}'
    gcloud('builds', 'submit', f'--tag={image}', f'--region={region}')

with tempfile.TemporaryDirectory(prefix='ventilation-deploy-') as temporary:
    for name, mode in [(job, 'live' if args.activate else 'dry-run'), (job + '-test', 'test')]:
        environment = {key: str(value) for key, value in config.items() if key not in ['TEST_NOW', 'PREVIEW_VARIANTS', 'FIXTURE_FILE', 'TEST_FIXTURE', 'TEST_NAMESPACE']}
        environment['RUN_MODE'] = mode
        if mode == 'test':
            environment['TEST_FIXTURE'] = 'true'
            environment['TEST_NAMESPACE'] = 'test-smoke'
        path = pathlib.Path(temporary) / f'{name}.json'
        path.write_text(json.dumps(environment))
        gcloud('run', 'jobs', 'deploy', name, f'--image={image}', f'--region={region}', f'--service-account={runner}', f'--env-vars-file={path}',
               f'--set-secrets=SLACK_BOT_TOKEN={secret}:latest', '--tasks=1', '--parallelism=1', '--max-retries=0', '--task-timeout=600s', '--cpu=1', '--memory=512Mi')

gcloud('run', 'jobs', 'add-iam-policy-binding', job, f'--region={region}', f'--member=serviceAccount:{scheduler}', '--role=roles/run.invoker', '--format=none')
gcloud('scheduler', 'jobs', 'update' if schedule_exists else 'create', 'http', schedule, f'--location={scheduler_region}',
       '--schedule=0 9 * * *', '--time-zone=Europe/Oslo', '--http-method=POST',
       f'--uri=https://run.googleapis.com/v2/projects/{project}/locations/{region}/jobs/{job}:run',
       f'--oauth-service-account-email={scheduler}', '--message-body={}',
       '--update-headers=Content-Type=application/json' if schedule_exists else '--headers=Content-Type=application/json',
       '--attempt-deadline=60s', '--max-retry-attempts=3', '--min-backoff=30s', '--max-backoff=300s', '--format=none')
if args.activate:
    gcloud('scheduler', 'jobs', 'resume', schedule, f'--location={scheduler_region}')
else:
    gcloud('scheduler', 'jobs', 'pause', schedule, f'--location={scheduler_region}')
pathlib.Path('.local').mkdir(exist_ok=True)
pathlib.Path('.local/deployment.json').write_text(json.dumps({'project': project, 'region': region, 'schedulerRegion': scheduler_region, 'job': job, 'scheduler': schedule, 'image': image, 'active': args.activate}, indent=2) + '\n')
print('Live schedule enabled for 09:00 Europe/Oslo.' if args.activate else 'Deployed in dry-run mode; schedule is paused.')
