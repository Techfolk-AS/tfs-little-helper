#!/usr/bin/env python3
"""Exercise the actual missed-run PromQL with Prometheus rule tests."""
import argparse
import json
import pathlib
import subprocess
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--promtool', default='promtool')
parser.add_argument('--write-only', type=pathlib.Path, help='Write the suite for a separate promtool invocation')
args = parser.parse_args()
query = (ROOT / 'infra/missed-run.promql').read_text().strip()
series = '{__name__="logging.googleapis.com/user/ventilation_success", monitored_resource="cloud_run_job", job_name="ventilation-reminders"}'


def check(hour, value=None):
    labels = '{job_name="ventilation-reminders", monitored_resource="cloud_run_job"}' if value == 1 else '{}'
    return {'expr': query, 'eval_time': f'{hour}h',
            'exp_samples': [] if value is None else [{'labels': labels, 'value': value}]}


def samples(*success_hours):
    # Test time starts Thursday 1970-01-01 UTC; Friday 08:00 is hour 32.
    return [{'series': series, 'values': ' '.join('1' if hour in success_hours else '0' for hour in range(133))}]


suite = {
    'evaluation_interval': '1h',
    'tests': [
        {
            'name': 'Weekend gap is quiet; missing Monday run alerts after the morning grace period',
            'interval': '1h', 'input_series': samples(32),
            'promql_expr_test': [check(33), check(57), check(81), check(104), check(105, 0)],
        },
        {
            'name': 'Monday winter run recovers after the weekend; missing Tuesday run still alerts',
            'interval': '1h', 'input_series': samples(32, 104),
            'promql_expr_test': [check(105), check(128), check(129, 0)],
        },
        {
            'name': 'Monday summer run at 07:00 UTC also prevents a false alert',
            'interval': '1h', 'input_series': samples(31, 103),
            'promql_expr_test': [check(105), check(128), check(129, 0)],
        },
        {
            'name': 'A completely absent metric alerts on Monday, including before the first successful run',
            'interval': '1h',
            'promql_expr_test': [check(57), check(81), check(104), check(105, 1)],
        },
    ],
}
if args.write_only:
    args.write_only.parent.mkdir(parents=True, exist_ok=True)
    args.write_only.write_text(json.dumps(suite))
else:
    with tempfile.TemporaryDirectory(prefix='ventilation-monitoring-') as directory:
        path = pathlib.Path(directory) / 'tests.json'
        path.write_text(json.dumps(suite))
        subprocess.run([args.promtool, 'test', 'rules', str(path)], check=True)
