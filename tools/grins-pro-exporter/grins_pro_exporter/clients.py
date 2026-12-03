"""Daily client export job: GrinS POTREB.DB -> minimal clients XML + manifest -> FTPS (run-files).

Runs as its own scheduled task with its own config ("job": "clients"), work/state/log dirs and
lock, so it never touches the product/stock export. Reuses the proven pieces of the product job:
stable A/B snapshot (only POTREB.DB), fail-closed Paradox reader with a pinned schema, verified
local writes and the run-files FTPS publication (manifest uploaded last = completion marker).

Personal data is minimised: only the fields Hairshop Pro needs to create and match dormant
accounts leave this machine (card code, Npp, name, phone, e-mail, blocked flag, created and
modified dates). Personal/registration codes, bank details, addresses, passwords and SoglKlient
are never read into the output. GrinS is opened read-only (copies only).
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import time
import traceback
from datetime import date
from typing import Callable, List, Optional
from xml.sax.saxutils import escape

from . import __version__
from .alerts import build_alert
from .config import ClientThresholds, Config  # noqa: F401 - ClientThresholds re-exported for tests
from .credentials import Credential, SecretError, read_windows_credential
from .paradox import ALPHA, DATE, LOGICAL, ExpectedSchema, ParadoxError, ParadoxTable
from .preflight import parse_xml_no_dtd
from .publish import FtpsPublisher, PublishError, make_tls_context, run_file_names
from .runner import (EXIT_CONFIG, EXIT_INTERNAL, EXIT_LOCKED, EXIT_OK, EXIT_PREFLIGHT, EXIT_PUBLISH, EXIT_SNAPSHOT,
                     EXIT_SOURCE, StageError, _read_json, host_timezone, write_verified)
from .runtime import JsonLogger, LockBusy, SingleInstanceLock
from .snapshot import SnapshotError, prune_runs, take_stable_snapshot, utc_iso

KIND = 'grins-clients'
CLIENT_FILES = ('POTREB.DB',)
LAST_GOOD = 'last-good-clients-manifest.json'
FIELDS = ('code', 'npp', 'name', 'phone', 'email', 'blocked', 'created', 'modified')

# Pinned from the POTREB.DB snapshot of 2026-12-03 (66 fields / 1140 B). Any schema change in
# GrinS stops the export (fail closed) until the reader is reviewed against the new layout.
POTREB_SCHEMA = ExpectedSchema(
    table='POTREB', record_size=1140, field_count=66,
    fingerprint='669a75112dbe84b5d86408e1731d01af249da4e7f07492df4a7cf07776bdae73',
    required=(('KlientKod', 0, ALPHA), ('KlientNpp', 1, ALPHA), ('KlientNai', 3, ALPHA), ('KlientTelef', 15, ALPHA),
              ('SozdData', 26, DATE), ('KorrData', 27, DATE), ('KlientMail', 37, ALPHA), ('KlientZapret', 38, LOGICAL)),
)
# Characters XML 1.0 cannot carry, plus C1 controls (cp1257 bytes the code page leaves undefined):
# replaced by U+FFFD so Hairshop Pro sees the value as damaged instead of guessing.
_BAD_CHARS = re.compile('[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff￾￿]')


def _text(v) -> str:
    if not isinstance(v, str):
        return ''
    return _BAD_CHARS.sub('�', v).strip()


def _date(raw) -> str:
    """Paradox DATE: 4 bytes, sign-flipped big-endian day number (1 = 0001-01-01)."""
    if not raw:
        return ''
    v = int.from_bytes(bytes([raw[0] ^ 0x80]) + bytes(raw[1:4]), 'big')
    if v >= 1 << 31:
        v -= 1 << 32
    try:
        return date.fromordinal(v).isoformat()
    except (ValueError, OverflowError):
        return 'invalid'


def _logical(raw) -> str:
    """'' = NULL (Hairshop Pro treats it as blocked), else 'true'/'false'."""
    if not raw:
        return ''
    return 'true' if raw[0] & 0x7F else 'false'


def read_clients(snapshot_dir: str) -> dict:
    table = ParadoxTable(os.path.join(snapshot_dir, 'POTREB.DB'))
    validation = table.validate(POTREB_SCHEMA)
    ix = table.index
    rows: List[dict] = []
    for r in table.records():
        rows.append({'code': _text(r[ix['KlientKod']]), 'npp': _text(r[ix['KlientNpp']]), 'name': _text(r[ix['KlientNai']]),
                     'phone': _text(r[ix['KlientTelef']]), 'email': _text(r[ix['KlientMail']]),
                     'blocked': _logical(r[ix['KlientZapret']]), 'created': _date(r[ix['SozdData']]),
                     'modified': _date(r[ix['KorrData']])})
    if len(rows) != validation['records']:
        raise ParadoxError('POTREB: decoded %d records, header says %d' % (len(rows), validation['records']))
    return {'rows': rows, 'validation': validation}


def render_clients_xml(rows: List[dict]) -> bytes:
    out = ['<?xml version="1.0" encoding="UTF-8"?>', '<clients>']
    for r in rows:
        out.append('<client>' + ''.join('<%s>%s</%s>' % (f, escape(r[f]), f) for f in FIELDS) + '</client>')
    out.append('</clients>')
    return ('\n'.join(out) + '\n').encode('utf-8')


def client_stats(rows: List[dict]) -> dict:
    """Aggregates only (no personal data): goes into the manifest and the log."""
    return {'rows': len(rows),
            'withCode': sum(1 for r in rows if r['code']),
            'withEmail': sum(1 for r in rows if r['email']),
            'blocked': {k: sum(1 for r in rows if r['blocked'] == k) for k in ('true', 'false', '')},
            'invalidDates': sum(1 for r in rows for f in ('created', 'modified') if r[f] == 'invalid'),
            'replacedCharacters': sum(1 for r in rows if any('�' in r[f] for f in FIELDS))}


def check_clients(rows: List[dict], xml: bytes, t: ClientThresholds, previous: Optional[dict]) -> dict:
    failures = []
    n = len(rows)
    if n < t.min_clients:
        failures.append('client count %d below minimum %d' % (n, t.min_clients))
    prev = (previous or {}).get('clientCount')
    if isinstance(prev, int) and prev > 0:
        if n < prev * (1 - t.max_drop_ratio):
            failures.append('client count dropped from %d to %d (more than %.0f%%)' % (prev, n, t.max_drop_ratio * 100))
        if n > prev * (1 + t.max_growth_ratio):
            failures.append('client count grew from %d to %d (more than %.0f%%)' % (prev, n, t.max_growth_ratio * 100))
    try:
        root = parse_xml_no_dtd(xml)
        if root.tag != 'clients' or len(root.findall('client')) != n:
            failures.append('rendered XML does not round-trip (%s, %d clients)' % (root.tag, len(root.findall('client'))))
    except Exception as e:  # noqa: BLE001
        failures.append('rendered XML is not well-formed: %s' % e)
    if failures:
        raise StageError('preflight', EXIT_PREFLIGHT, '; '.join(failures))
    return {'clientCount': n, 'previousClientCount': prev}


def build_clients_manifest(run_id: str, mode: str, xml: bytes, stats: dict, validation: dict, snap: Optional[dict],
                           xml_name: str, started_at: Optional[str]) -> dict:
    files = (snap or {}).get('files', {})
    return {
        'schemaVersion': 1,
        'kind': KIND,
        'exporterVersion': __version__,
        'runId': run_id,
        'runStartedAt': started_at,
        'mode': mode,
        'generatedAt': utc_iso(),
        'hostTimeZone': host_timezone(),
        'sourceSnapshotAt': (snap or {}).get('snapshotAt'),
        'sourceHashes': {n: f['sha256'] for n, f in files.items()},
        'sourceFiles': files,
        'sourceTables': {'POTREB': validation},
        'xmlFileName': xml_name,
        'xmlSha256': hashlib.sha256(xml).hexdigest(),
        'xmlSizeBytes': len(xml),
        'clientCount': stats['rows'],
        'fields': list(FIELDS),
        'stats': stats,
    }


def run_clients(cfg: Config, mode: str, log: JsonLogger,
                credential_reader: Callable[[str], Credential] = read_windows_credential,
                publisher_factory: Optional[Callable[..., FtpsPublisher]] = None,
                snapshotter: Callable[..., dict] = take_stable_snapshot) -> int:
    """mode: 'dry-run' | 'shadow' | 'publish'. Same invariant as the product job: nothing leaves
    the machine before every check passed, and a failed run leaves the last complete pair intact."""
    run_id = log.run_id
    started, started_at = time.monotonic(), utc_iso()
    elapsed = lambda: round(time.monotonic() - started, 1)  # noqa: E731
    lock = SingleInstanceLock(cfg.state_dir)
    stage = 'lock'
    try:
        lock.acquire(run_id)
    except LockBusy as e:
        log('clients_export_skipped', level='warning', stage=stage, reason=str(e))
        return EXIT_LOCKED
    run_dir = os.path.join(cfg.work_dir, 'runs', run_id)
    try:
        log('clients_export_started', mode=mode, exporterVersion=__version__, source=cfg.source_db_path)
        if cfg.publish and cfg.publish.layout != 'run-files':
            raise StageError('config', EXIT_CONFIG, 'the clients job publishes only with publish.layout "run-files"')
        stage = 'snapshot'
        try:
            snap = snapshotter(cfg.source_db_path, run_dir, max_attempts=cfg.max_attempts, pause_seconds=cfg.pause_seconds,
                               retry_delay_seconds=cfg.retry_delay_seconds, log=log, required_files=CLIENT_FILES)
        except (SnapshotError, OSError) as e:
            raise StageError(stage, EXIT_SNAPSHOT, str(e))

        stage = 'paradox_validation'
        try:
            data = read_clients(snap['dir'])
        except ParadoxError as e:
            raise StageError(stage, EXIT_SOURCE, str(e))
        rows = data['rows']
        xml = render_clients_xml(rows)
        stats = client_stats(rows)
        log('clients_export_generated', stats=stats, xmlSizeBytes=len(xml), xmlSha256=hashlib.sha256(xml).hexdigest())

        stage = 'preflight'
        previous = _read_json(os.path.join(cfg.state_dir, LAST_GOOD))
        metrics = check_clients(rows, xml, cfg.client_thresholds, previous)
        run_files = bool(cfg.publish)
        xml_name = run_file_names(run_id)[0] if run_files else 'clients.xml'
        manifest = build_clients_manifest(run_id, mode, xml, stats, data['validation'], snap, xml_name, started_at)
        log('clients_preflight_completed', metrics=metrics)
        if mode == 'dry-run':
            log('clients_export_completed', mode=mode, published=False, xmlSha256=manifest['xmlSha256'], durationSeconds=elapsed())
            return EXIT_OK

        stage = 'local_output'
        out_dir = os.path.join(cfg.output_dir, run_id)
        os.makedirs(out_dir, exist_ok=False)
        xml_path = os.path.join(out_dir, 'clients.xml')
        manifest_path = os.path.join(out_dir, 'clients.manifest.json')
        manifest_bytes = json.dumps(manifest, ensure_ascii=False, indent=2).encode('utf-8')
        try:
            write_verified(xml_path, xml)
            write_verified(manifest_path, manifest_bytes)
        except OSError as e:
            raise StageError(stage, EXIT_INTERNAL, str(e))
        log('clients_local_output_written', outputDir=out_dir)

        if mode == 'publish':
            stage = 'publish'
            p = cfg.publish
            if not p:
                raise StageError(stage, EXIT_CONFIG, 'publish mode without publish configuration')
            with open(xml_path, 'rb') as fh:
                if hashlib.sha256(fh.read()).hexdigest() != manifest['xmlSha256']:
                    raise StageError(stage, EXIT_PUBLISH, 'local clients.xml changed after validation; not publishing')
            try:
                cred = credential_reader(p.credential_target)
                factory = publisher_factory or FtpsPublisher
                publisher = factory(host=p.host, port=p.port, remote_dir=p.remote_dir, credential=cred,
                                    context=make_tls_context(p.ca_file), timeout=p.timeout_seconds,
                                    require_remote_size=p.require_remote_size, log=log)
                published = publisher.publish_run(run_id, xml_path, manifest_path, p.keep_remote_runs)
            except (PublishError, SecretError, OSError) as e:
                raise StageError(stage, EXIT_PUBLISH, str(e))
            log('clients_publish_completed', target=p.label, remoteDir=p.remote_dir, result=published,
                xmlSha256=manifest['xmlSha256'])

        write_verified(os.path.join(cfg.state_dir, LAST_GOOD), manifest_bytes)
        prune_runs(cfg.output_dir, cfg.keep_outputs)
        log('clients_export_completed', mode=mode, published=mode == 'publish', xmlSha256=manifest['xmlSha256'],
            clientCount=manifest['clientCount'], durationSeconds=elapsed())
        return EXIT_OK
    except StageError as e:
        _fail(cfg, log, e.stage, e.reason, credential_reader, duration=elapsed())
        return e.code
    except Exception as e:  # noqa: BLE001 - last line of defence, still fail closed
        _fail(cfg, log, stage, '%s: %s' % (e.__class__.__name__, e), credential_reader, traceback.format_exc(limit=5), elapsed())
        return EXIT_INTERNAL
    finally:
        prune_runs(os.path.join(cfg.work_dir, 'runs'), cfg.keep_runs)
        lock.release()


def _fail(cfg: Config, log: JsonLogger, stage: str, reason: str, credential_reader, tb: Optional[str] = None,
          duration: Optional[float] = None) -> None:
    log('clients_export_failed', level='error', stage=stage, reason=reason, durationSeconds=duration,
        **({'traceback': tb} if tb else {}))
    body = {'runId': log.run_id, 'job': 'clients', 'stage': stage, 'reason': reason, 'at': utc_iso(),
            'note': 'No new client export was published; the previous complete client export on the FTPS server is unchanged. '
                    'Hairshop Pro keeps its client data as it is until the next successful export.'}
    try:
        build_alert(cfg.alerts, credential_reader).send('[GrinsProExporter] client export failed at %s' % stage, body)
        if (cfg.alerts or {}).get('type', 'none') != 'none':
            log('alert_sent', type=cfg.alerts.get('type'))
    except Exception as e:  # noqa: BLE001 - alert problems never mask the failure itself
        log('alert_failed', level='error', reason='%s: %s' % (e.__class__.__name__, str(e)[:200]))
