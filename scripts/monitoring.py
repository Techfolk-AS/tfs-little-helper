#!/usr/bin/env python3
"""Create idempotent error and missed-run alerts for the production runner."""
import argparse
import json
import pathlib
import subprocess
import urllib.error
import urllib.request

parser = argparse.ArgumentParser()
parser.add_argument('--project', required=True)
parser.add_argument('--email', required=True)
args = parser.parse_args()
project = args.project
token = subprocess.check_output(['gcloud', 'auth', 'print-access-token', f'--project={project}'], text=True).strip()


def call(host, path, data=None, method=None):
    request = urllib.request.Request(f'https://{host}/{path}', data=json.dumps(data).encode() if data is not None else None,
                                     headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'}, method=method)
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        raise RuntimeError(f'{path}: {error.code} {json.load(error).get("error", {}).get("message", "API error")}') from None


base = f'v3/projects/{project}'
channels = call('monitoring.googleapis.com', base + '/notificationChannels').get('notificationChannels', [])
channel = next((item for item in channels if item.get('type') == 'email' and item.get('labels', {}).get('email_address') == args.email), None)
if not channel:
    channel = call('monitoring.googleapis.com', base + '/notificationChannels', {
        'type': 'email', 'displayName': 'Ventilasjon – operatør', 'labels': {'email_address': args.email}, 'enabled': True,
    })

resource_filter = 'resource.type="cloud_run_job" AND resource.labels.job_name="ventilation-reminders"'
metric_name = 'ventilation_success'
metric = {
    'name': metric_name,
    'description': 'Successful production-target runs, including deployment dry-runs',
    'filter': resource_filter + ' AND jsonPayload.event="run_complete" AND jsonPayload.errors=0 AND NOT jsonPayload.locked=true',
    'metricDescriptor': {'metricKind': 'DELTA', 'valueType': 'INT64', 'unit': '1'},
}
metrics_path = f'v2/projects/{project}/metrics'
metrics = call('logging.googleapis.com', metrics_path).get('metrics', [])
if any(item.get('name') == metric_name for item in metrics):
    call('logging.googleapis.com', metrics_path + '/' + metric_name, metric, method='PUT')
else:
    call('logging.googleapis.com', metrics_path, metric)

policies = call('monitoring.googleapis.com', base + '/alertPolicies').get('alertPolicies', [])
common = {'combiner': 'OR', 'enabled': True, 'notificationChannels': [channel['name']]}
desired = [
    {
        **common, 'displayName': 'Ventilasjon: feil i daglig kjøring',
        'conditions': [{'displayName': 'Runner logged an error', 'conditionMatchedLog': {'filter': resource_filter + ' AND severity>=ERROR'}}],
        'alertStrategy': {'notificationRateLimit': {'period': '86400s'}, 'autoClose': '86400s'},
        'documentation': {'mimeType': 'text/markdown', 'content': 'Ventilasjonspåminnelsene feilet. Se Cloud Run-loggene og `ventilation/live` i Firestore. Ved `pending`: kontroller botens DM før manuell nullstilling.'},
    },
    {
        **common, 'displayName': 'Ventilasjon: ingen vellykket kjøring på 25 timer',
        'conditions': [{'displayName': 'No successful run in 25 hours', 'conditionPrometheusQueryLanguage': {
            'query': '(sum(sum_over_time({__name__="logging.googleapis.com/user/ventilation_success", monitored_resource="cloud_run_job", job_name="ventilation-reminders"}[25h])) == 0) or absent_over_time({__name__="logging.googleapis.com/user/ventilation_success", monitored_resource="cloud_run_job", job_name="ventilation-reminders"}[25h])',
            'duration': '300s', 'evaluationInterval': '300s',
        }}],
        'documentation': {'mimeType': 'text/markdown', 'content': 'Sjekk at Cloud Scheduler-jobben er aktiv og at den daglige Cloud Run-jobben fullfører uten feil. Ordinær kjøring er kl. 09.00 Europe/Oslo.'},
    },
]
names = []
for policy in desired:
    existing = next((item for item in policies if item.get('displayName') == policy['displayName']), None)
    if existing:
        policy['name'] = existing['name']
        result = call('monitoring.googleapis.com', 'v3/' + existing['name'], policy, method='PATCH')
    else:
        result = call('monitoring.googleapis.com', base + '/alertPolicies', policy)
    names.append(result['name'])
pathlib.Path('.local').mkdir(exist_ok=True)
pathlib.Path('.local/monitoring.json').write_text(json.dumps({'channel': channel['name'], 'policies': names}, indent=2) + '\n')
print(json.dumps({'notification_channel': channel['name'], 'policies': names}))
