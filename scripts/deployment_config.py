#!/usr/bin/env python3
"""Materialize private Terraform configuration for a production deployment."""
import json
import os
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parents[1]


def write_configuration(configuration, directory, outputs):
    if 'SLACK_BOT_TOKEN' in configuration or any(
        item.get('name') == 'SLACK_BOT_TOKEN' for item in configuration.get('runner_environment', [])
    ):
        raise ValueError('Bot token values belong in Secret Manager, not Terraform configuration')
    selected = {
        'project_id': configuration['project_id'],
        'region': configuration.get('region', 'europe-north1'),
        'state_bucket': configuration['state_bucket'],
    }
    if any(not re.fullmatch(r'[a-z0-9][a-z0-9._-]+', value) for value in selected.values()):
        raise ValueError('Invalid project, region or state bucket identifier')

    def mask(value):
        if isinstance(value, dict):
            for item in value.values():
                mask(item)
        elif isinstance(value, list):
            for item in value:
                mask(item)
        elif isinstance(value, str) and value:
            escaped = value.replace('%', '%25').replace('\r', '%0D').replace('\n', '%0A')
            print('::add-mask::' + escaped)

    mask(configuration)
    for name, content in {
        'private.auto.tfvars.json': json.dumps(configuration),
        'backend.hcl': f'bucket = {json.dumps(selected["state_bucket"])}\nprefix = "ventilation/terraform"\n',
    }.items():
        descriptor = os.open(directory / name, os.O_WRONLY | os.O_CREAT, 0o600)
        with os.fdopen(descriptor, 'w') as target:
            os.fchmod(target.fileno(), 0o600)
            target.truncate(0)
            target.write(content + '\n')
    with outputs.open('a') as target:
        for name, value in selected.items():
            target.write(f'{name}={value}\n')


if __name__ == '__main__':
    source = os.environ.get('TFVARS_JSON')
    if not source:
        raise SystemExit('Configure the production environment secret TFVARS_JSON before deployment')
    write_configuration(json.loads(source), ROOT / 'infra', pathlib.Path(os.environ['GITHUB_OUTPUT']))
