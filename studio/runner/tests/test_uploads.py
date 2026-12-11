"""Upload bytes, project-local lookup and recovery after interrupted writes."""

import hashlib
import io
from pathlib import Path

import pytest

from tcmstudio import jobs


def save(uploads, name, data=b"data", project="a"):
    return uploads.save(io.BytesIO(data), len(data), name, project_id=project)


@pytest.mark.parametrize("name", ["meta.json", "META.JSON", "方剂" * 46 + ".csv"])
def test_upload_name_preserves_original_bytes_and_metadata(tmp_path, name):
    uploads = jobs.Uploads(tmp_path)
    meta, created = save(uploads, name)
    assert created and meta["name"] == name
    assert uploads.get(meta["id"]) == meta
    path = uploads.path(meta["id"])
    assert path.read_bytes() == b"data"
    assert hashlib.sha256(path.read_bytes()).hexdigest() == meta["sha256"]
    assert path.suffix.lower() == Path(name).suffix.lower()
    assert save(uploads, name) == (meta, False)


def test_upload_names_and_deduplication_are_local_to_a_project(tmp_path):
    uploads = jobs.Uploads(tmp_path)
    a, _ = save(uploads, "data.tsv")
    assert uploads.by_name("data.tsv", "b") is None
    b, created = save(uploads, "data.tsv", project="b")
    assert created and a["id"] != b["id"]
    assert uploads.by_name("data.tsv", "a") == a
    assert uploads.by_name("data.tsv", "b") == b
    assert uploads.delete(a["id"])
    assert uploads.path(b["id"]).read_bytes() == b"data"
    # Older clients sent no project id. Their inputs can still be resolved.
    legacy, _ = save(uploads, "data.tsv", project=None)
    assert uploads.by_name("data.tsv", "a") == legacy
    assert uploads.by_name("data.tsv", "b") == b


def test_same_second_replacements_choose_the_latest_file(tmp_path, monkeypatch):
    uploads = jobs.Uploads(tmp_path)
    monkeypatch.setattr(jobs, "_now", lambda: 1000)
    old, _ = save(uploads, "x.txt", b"first")
    new, _ = save(uploads, "x.txt", b"second")
    monkeypatch.setattr(uploads, "_all", lambda: [old, new])
    assert uploads.by_name("x.txt", "a") == new


def test_failed_metadata_write_cleans_up_the_payload(tmp_path, monkeypatch):
    uploads = jobs.Uploads(tmp_path)

    def fail(*args):
        raise OSError("write failed")

    monkeypatch.setattr(jobs, "_write_json", fail)
    with pytest.raises(OSError, match="write failed"):
        save(uploads, "paper.txt")
    assert not list(tmp_path.glob("u_*"))
    assert not list((tmp_path / ".incoming").iterdir())
