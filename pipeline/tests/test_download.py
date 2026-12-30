"""The shared downloader: transient failures (Cloudflare 522, 5xx, dropped connections) are retried, real ones are not."""
from __future__ import annotations

from pathlib import Path

import pytest
import requests

from housemap.common import download as dl


class Reply:
    """What `requests.get(..., stream=True)` returns, as a context manager."""

    def __init__(self, status: int = 200, chunks: tuple[bytes, ...] = (b"abc", b"def"), break_after: int | None = None):
        self.status_code = status
        self.chunks = chunks
        self.break_after = break_after  # the connection drops after this many chunks
        self.headers = {"content-length": str(sum(map(len, chunks)))}

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.HTTPError(f"{self.status_code} Error", response=self)

    def iter_content(self, size):
        for i, chunk in enumerate(self.chunks):
            if self.break_after is not None and i == self.break_after:
                raise requests.exceptions.ChunkedEncodingError("Connection broken: IncompleteRead")
            yield chunk


@pytest.fixture
def server(monkeypatch):
    """Serve the given replies one per request; returns (requests made, seconds slept)."""
    made: list[str] = []
    slept: list[float] = []
    replies: list = []

    def get(url, **kwargs):
        made.append(url)
        reply = replies.pop(0)
        if isinstance(reply, BaseException):
            raise reply
        return reply

    monkeypatch.setattr(dl.requests, "get", get)
    monkeypatch.setattr(dl.time, "sleep", slept.append)
    return replies, made, slept


def test_a_gateway_timeout_is_retried_with_growing_pauses(tmp_path: Path, server):
    replies, made, slept = server
    replies += [Reply(522), Reply(503), Reply()]
    dest = dl.download("https://example.org/a.csv", tmp_path / "a.csv", log=lambda *_: None, backoff=2)
    assert dest.read_bytes() == b"abcdef" and len(made) == 3
    assert slept == [2, 6]
    assert not list(tmp_path.glob("*.part"))


def test_a_connection_that_drops_midway_starts_the_file_again(tmp_path: Path, server):
    replies, made, slept = server
    replies += [Reply(break_after=1), requests.ConnectTimeout("proxy"), Reply()]
    dest = dl.download("https://example.org/b.csv", tmp_path / "b.csv", log=lambda *_: None, backoff=1)
    assert dest.read_bytes() == b"abcdef"  # not "abc" + "abcdef"
    assert len(made) == 3 and len(slept) == 2


@pytest.mark.parametrize("status", [401, 403, 404])
def test_a_missing_or_refused_file_fails_at_once(tmp_path: Path, server, status):
    replies, made, slept = server
    replies.append(Reply(status))
    with pytest.raises(requests.HTTPError) as caught:
        dl.download("https://example.org/c.csv", tmp_path / "c.csv", log=lambda *_: None)
    assert caught.value.response.status_code == status
    assert len(made) == 1 and slept == []
    assert not list(tmp_path.iterdir())


def test_it_gives_up_after_the_last_attempt_and_leaves_nothing_behind(tmp_path: Path, server):
    replies, made, slept = server
    replies += [Reply(522)] * 3
    with pytest.raises(requests.HTTPError) as caught:
        dl.download("https://example.org/d.csv", tmp_path / "d.csv", log=lambda *_: None, tries=3, backoff=1)
    assert caught.value.response.status_code == 522
    assert len(made) == 3 and slept == [1, 3]
    assert not list(tmp_path.iterdir())


def test_a_full_disk_is_not_retried(tmp_path: Path, server, monkeypatch):
    replies, made, slept = server
    replies.append(Reply())
    monkeypatch.setattr(Path, "open", lambda self, *a, **k: (_ for _ in ()).throw(OSError(28, "No space left on device")))
    with pytest.raises(OSError, match="No space"):
        dl.download("https://example.org/e.csv", tmp_path / "e.csv", log=lambda *_: None)
    assert len(made) == 1 and slept == []


def test_an_existing_file_is_not_downloaded_again(tmp_path: Path, server):
    replies, made, _ = server
    (tmp_path / "f.csv").write_bytes(b"cached")
    assert dl.download("https://example.org/f.csv", tmp_path / "f.csv", log=lambda *_: None).read_bytes() == b"cached"
    assert made == []
