"""Client export job (job "clients"). Synthetic POTREB tables only: fictional names and addresses."""
import io
import json
import os
import tempfile
import unittest
from datetime import date

from grins_pro_exporter import __main__ as cli
from grins_pro_exporter import clients, runner
from grins_pro_exporter.config import ConfigError, load_config, parse_config
from grins_pro_exporter.credentials import Credential
from grins_pro_exporter.paradox import ParadoxError
from grins_pro_exporter.preflight import parse_xml_no_dtd
from grins_pro_exporter.publish import PublishError
from grins_pro_exporter.runtime import JsonLogger, SingleInstanceLock

from fixtures import CENIC_FIELDS, client, write_clients, write_table


def creds(target):
    return Credential(target, 'user', 'top-secret-value')


class FakePublisher:
    calls = []
    fail = None

    def __init__(self, **kw):
        self.kw = kw

    def publish_run(self, run_id, xml_path, manifest_path, keep_remote_runs):
        if FakePublisher.fail:
            raise PublishError(FakePublisher.fail)
        with open(manifest_path, encoding='utf-8') as fh:
            FakePublisher.calls.append((run_id, json.load(fh), keep_remote_runs, self.kw['remote_dir']))
        return {'layout': 'run-files', 'pruned': [], 'pruneWarnings': 0}

    def publish(self, *a):  # the fixed layout must never be used by the clients job
        raise AssertionError('fixed-layout publish called by the clients job')


class Alerts:
    sent = []


def many(n, start=1):
    return [client(str(start + i), name='Klients %d' % (start + i), email='k%d@example.invalid' % (start + i)) for i in range(n)]


class ClientsBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        t = self.tmp.name
        self.live = os.path.join(t, 'live')
        write_clients(self.live, many(12))
        self.raw = {
            'job': 'clients', 'mode': 'shadow', 'source': {'dbPath': self.live},
            'paths': {k: os.path.join(t, k) for k in ('workDir', 'outputDir', 'logDir', 'stateDir')},
            'snapshot': {'pauseBetweenCopiesSeconds': 0, 'retryDelaySeconds': 0, 'keepRuns': 1},
            'keepOutputs': 3,
            'clientsPreflight': {'minClients': 10},
        }
        FakePublisher.calls, FakePublisher.fail = [], None

    def tearDown(self):
        self.tmp.cleanup()

    def cfg(self, **over):
        raw = json.loads(json.dumps(self.raw))
        raw.update(over)
        return parse_config(raw)

    def publish_cfg(self, **over):
        return self.cfg(mode='publish', publish={'host': 'ftps.example.invalid', 'remoteDir': '/clients', 'layout': 'run-files',
                                                 'keepRemoteRuns': 3, 'credentialTarget': 'GrinsProExporter/ftps'}, **over)

    def go(self, cfg, mode):
        log = JsonLogger(cfg.log_dir, runner.new_run_id(), stream=io.StringIO())
        code = clients.run_clients(cfg, mode, log, credential_reader=creds, publisher_factory=FakePublisher)
        return code, [e['event'] for e in log.events], log

    def outputs(self, cfg):
        return sorted(os.listdir(cfg.output_dir)) if os.path.isdir(cfg.output_dir) else []


class ReadAndRenderTests(ClientsBase):
    def test_decodes_minimal_fields_and_never_outputs_other_columns(self):
        d = os.path.join(self.tmp.name, 'snap')
        write_clients(d, [
            client('  42', name='Ēriks Bērziņš', email=' eriks@example.invalid ', phone='+371 2000 0000', blocked=False,
                   created=date(2024, 5, 1), modified=date(2026, 11, 30), KlientRegNum='SECRET-REG', SoglKlient=True,
                   KlientAdr='Fiktīvā iela 1', BankaNai='Banka X'),
            client('7', name='Blocked Person', blocked=True),
            client('8', name='Null Flag', blocked=None, created=99999999),
        ])
        rows = clients.read_clients(d)['rows']
        self.assertEqual(rows[0], {'code': '42', 'npp': '1', 'name': 'Ēriks Bērziņš', 'phone': '+371 2000 0000',
                                   'email': 'eriks@example.invalid', 'blocked': 'false', 'created': '2024-05-01',
                                   'modified': '2026-11-30'})
        self.assertEqual((rows[1]['blocked'], rows[2]['blocked']), ('true', ''))
        self.assertEqual((rows[1]['created'], rows[2]['created']), ('', 'invalid'))
        xml = clients.render_clients_xml(rows)
        for leaked in (b'SECRET-REG', 'Fiktīvā'.encode('utf-8'), b'Banka X', b'Sogl'):
            self.assertNotIn(leaked, xml)

    def test_undefined_and_control_bytes_become_replacement_characters(self):
        d = os.path.join(self.tmp.name, 'snap')
        write_clients(d, [client('1', name=b'Ann\x81a\x01'), client('2', name='A & B <C>')])
        rows = clients.read_clients(d)['rows']
        self.assertEqual(rows[0]['name'], 'Ann�a�')
        root = parse_xml_no_dtd(clients.render_clients_xml(rows))
        self.assertEqual([c.findtext('name') for c in root.findall('client')], ['Ann�a�', 'A & B <C>'])
        self.assertEqual(clients.client_stats(rows)['replacedCharacters'], 1)

    def test_schema_change_is_refused(self):
        d = os.path.join(self.tmp.name, 'snap')
        os.makedirs(d)
        write_table(os.path.join(d, 'POTREB.DB'), CENIC_FIELDS, [])
        with self.assertRaises(ParadoxError):
            clients.read_clients(d)


class ConfigTests(ClientsBase):
    def test_job_defaults_to_products_and_is_validated(self):
        raw = dict(self.raw)
        raw.pop('job')
        self.assertEqual(parse_config(raw).job, 'products')
        with self.assertRaises(ConfigError):
            self.cfg(job='orders')

    def test_clients_job_requires_run_files_layout(self):
        with self.assertRaises(ConfigError):
            self.cfg(publish={'host': 'h', 'remoteDir': '/c', 'credentialTarget': 't', 'layout': 'fixed'})

    def test_config_file_with_bom_loads(self):
        path = os.path.join(self.tmp.name, 'bom.json')
        with open(path, 'w', encoding='utf-8-sig') as fh:
            json.dump(self.raw, fh)
        self.assertEqual(load_config(path).job, 'clients')

    def test_client_thresholds_validated(self):
        with self.assertRaises(ConfigError):
            self.cfg(clientsPreflight={'maxDropRatio': 1.5})


class RunTests(ClientsBase):
    def test_shadow_writes_local_pair_and_never_publishes(self):
        cfg = self.cfg()
        code, events, _ = self.go(cfg, 'shadow')
        self.assertEqual(code, runner.EXIT_OK, events)
        self.assertEqual(FakePublisher.calls, [])
        (out,) = self.outputs(cfg)
        with open(os.path.join(cfg.output_dir, out, 'clients.manifest.json'), encoding='utf-8') as fh:
            m = json.load(fh)
        self.assertEqual((m['kind'], m['clientCount'], m['xmlFileName']), ('grins-clients', 12, 'clients.xml'))
        self.assertEqual(list(m['sourceFiles']), ['POTREB.DB'])
        with open(os.path.join(cfg.output_dir, out, 'clients.xml'), 'rb') as fh:
            self.assertEqual(len(parse_xml_no_dtd(fh.read()).findall('client')), 12)
        self.assertTrue(os.path.exists(os.path.join(cfg.state_dir, clients.LAST_GOOD)))

    def test_only_potreb_is_needed_in_the_source(self):
        self.assertEqual(sorted(os.listdir(self.live)), ['POTREB.DB'])
        self.assertEqual(self.go(self.cfg(), 'dry-run')[0], runner.EXIT_OK)

    def test_dry_run_writes_nothing(self):
        cfg = self.cfg()
        code, events, _ = self.go(cfg, 'dry-run')
        self.assertEqual(code, runner.EXIT_OK)
        self.assertEqual(self.outputs(cfg), [])
        self.assertFalse(os.path.exists(os.path.join(cfg.state_dir, clients.LAST_GOOD)))

    def test_publish_uses_run_files_with_unique_names(self):
        cfg = self.publish_cfg()
        code, events, log = self.go(cfg, 'publish')
        self.assertEqual(code, runner.EXIT_OK, events)
        ((run_id, manifest, keep, remote_dir),) = FakePublisher.calls
        self.assertEqual(run_id, log.run_id)
        self.assertEqual(manifest['xmlFileName'], 'export-%s.xml' % run_id)
        self.assertEqual((manifest['runId'], manifest['kind'], keep, remote_dir), (run_id, 'grins-clients', 3, '/clients'))

    def test_too_few_clients_fails_closed_before_publishing(self):
        cfg = self.publish_cfg(clientsPreflight={'minClients': 50})
        code, events, _ = self.go(cfg, 'publish')
        self.assertEqual(code, runner.EXIT_PREFLIGHT)
        self.assertEqual(FakePublisher.calls, [])
        self.assertIn('clients_export_failed', events)

    def test_drop_against_last_good_fails_closed(self):
        cfg = self.publish_cfg()
        self.assertEqual(self.go(cfg, 'publish')[0], runner.EXIT_OK)
        write_clients(self.live, many(10))   # 12 -> 10 = -17 %
        FakePublisher.calls = []
        code, events, _ = self.go(cfg, 'publish')
        self.assertEqual(code, runner.EXIT_PREFLIGHT)
        self.assertEqual(FakePublisher.calls, [])

    def test_publish_failure_keeps_last_good_unchanged(self):
        cfg = self.publish_cfg()
        FakePublisher.fail = 'server said no'
        code, _, _ = self.go(cfg, 'publish')
        self.assertEqual(code, runner.EXIT_PUBLISH)
        self.assertFalse(os.path.exists(os.path.join(cfg.state_dir, clients.LAST_GOOD)))

    def test_second_instance_is_skipped(self):
        cfg = self.cfg()
        lock = SingleInstanceLock(cfg.state_dir)
        lock.acquire('other')
        try:
            self.assertEqual(self.go(cfg, 'shadow')[0], runner.EXIT_LOCKED)
        finally:
            lock.release()

    def test_cli_dispatches_clients_job_and_build_clients(self):
        cfg_path = os.path.join(self.tmp.name, 'config.clients.json')
        with open(cfg_path, 'w', encoding='utf-8') as fh:
            json.dump(self.raw, fh)
        self.assertEqual(cli.main(['--config', cfg_path, 'run', '--dry-run']), runner.EXIT_OK)
        out = os.path.join(self.tmp.name, 'offline.xml')
        self.assertEqual(cli.main(['build-clients', '--snapshot-dir', self.live, '--out', out]), runner.EXIT_OK)
        with open(out, 'rb') as fh:
            self.assertEqual(len(parse_xml_no_dtd(fh.read()).findall('client')), 12)


if __name__ == '__main__':
    unittest.main()
