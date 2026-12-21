"""Check the dummy release artifact before it reaches VirusTotal."""

# standard imports
from pathlib import Path
import subprocess
import sys

# lib imports
import pytest

PRE_CI = Path(__file__).resolve().parents[2] / 'actions' / 'release_create' / 'pre-ci.sh'
pytestmark = pytest.mark.skipif(sys.platform != 'linux', reason='The release_create CI jobs run on Ubuntu')


def test_scan_fixtures_differ_between_jobs(tmp_path):
    """Matrix jobs and retries can share the same GitHub job and run IDs."""
    payloads = set()
    for job in ('prerelease', 'draft', 'retry'):
        workspace = tmp_path / job
        workspace.mkdir()
        subprocess.run(['bash', PRE_CI], cwd=workspace, check=True)
        payloads.add((workspace / 'dist' / 'dummy-binary').read_bytes())

    assert len(payloads) == 3


def test_scan_fixture_is_executable(tmp_path):
    """The uploaded script must run successfully."""
    subprocess.run(['bash', PRE_CI], cwd=tmp_path, check=True)
    subprocess.run([tmp_path / 'dist' / 'dummy-binary'], cwd=tmp_path, check=True)
