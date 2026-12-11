import contextlib
import importlib.util
import io
import json
import pathlib
import stat
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('deployment_config', pathlib.Path(__file__).resolve().parents[1] / 'scripts/deployment_config.py')
deployment_config = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deployment_config)


class DeploymentConfigurationTests(unittest.TestCase):
    def configuration(self):
        return {
            'project_id': 'example-project', 'region': 'europe-north1',
            'state_bucket': 'example-state', 'active': True,
            'runner_environment': [{'name': 'RESOURCE_CALENDAR_ID', 'value': 'private-calendar@example.com'}],
        }

    def test_round_trip_private_configuration_and_backend(self):
        with tempfile.TemporaryDirectory() as directory, contextlib.redirect_stdout(io.StringIO()):
            root = pathlib.Path(directory)
            outputs = root / 'outputs'
            configuration = self.configuration()
            deployment_config.write_configuration(configuration, root, outputs)
            self.assertEqual(json.loads((root / 'private.auto.tfvars.json').read_text()), configuration)
            self.assertIn('prefix = "ventilation/terraform"', (root / 'backend.hcl').read_text())
            self.assertEqual(stat.S_IMODE((root / 'private.auto.tfvars.json').stat().st_mode), 0o600)
            self.assertIn('project_id=example-project\n', outputs.read_text())

    def test_nested_settings_are_masked_with_workflow_command_escaping(self):
        configuration = self.configuration()
        configuration['runner_environment'][0]['value'] = 'private%value\nsecond-line'
        with tempfile.TemporaryDirectory() as directory, contextlib.redirect_stdout(io.StringIO()) as log:
            root = pathlib.Path(directory)
            deployment_config.write_configuration(configuration, root, root / 'outputs')
            self.assertIn('::add-mask::private%25value%0Asecond-line', log.getvalue())

    def test_token_payload_cannot_enter_terraform_configuration(self):
        for configuration in [self.configuration() | {'SLACK_BOT_TOKEN': 'synthetic'},
                              self.configuration() | {'runner_environment': [{'name': 'SLACK_BOT_TOKEN', 'value': 'synthetic'}]}]:
            with tempfile.TemporaryDirectory() as directory:
                root = pathlib.Path(directory)
                with self.assertRaises(ValueError):
                    deployment_config.write_configuration(configuration, root, root / 'outputs')
                self.assertFalse((root / 'private.auto.tfvars.json').exists())

    def test_output_identifiers_cannot_inject_additional_workflow_outputs(self):
        configuration = self.configuration() | {'project_id': 'example\nregion=other-region'}
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            with self.assertRaises(ValueError):
                deployment_config.write_configuration(configuration, root, root / 'outputs')
            self.assertFalse((root / 'outputs').exists())


if __name__ == '__main__':
    unittest.main()
