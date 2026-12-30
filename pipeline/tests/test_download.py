"""The shared downloader: transient failures (Cloudflare 522, 5xx, dropped connections) are retried, real ones are not."""
from __future__ import annotations

from datetime import date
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


@pytest.fixture
def head(monkeypatch):
    """Serve the given replies one per HEAD request; returns (replies, urls asked, seconds slept)."""
    replies: list = []
    made: list[str] = []
    slept: list[float] = []

    def fake_head(url, **kwargs):
        made.append(url)
        reply = replies.pop(0)
        if isinstance(reply, BaseException):
            raise reply
        return reply

    monkeypatch.setattr(dl.requests, "head", fake_head)
    monkeypatch.setattr(dl.time, "sleep", slept.append)
    return replies, made, slept


@pytest.mark.parametrize(("status", "published"), [(200, True), (404, False), (403, False)])
def test_a_file_is_published_when_it_answers_200_and_absent_on_404_or_s3s_403(head, status, published):
    replies, made, slept = head
    replies.append(Reply(status))
    assert dl.is_published("https://example.org/pp-2026.csv", log=lambda *_: None) is published
    assert len(made) == 1 and slept == []


def test_a_flaky_network_is_retried_and_never_read_as_not_published(head):
    replies, made, slept = head
    replies += [requests.ConnectTimeout("proxy"), Reply(503), Reply(200)]
    assert dl.is_published("https://example.org/a.csv", log=lambda *_: None, backoff=2) is True
    assert len(made) == 3 and slept == [2, 6]

    replies += [Reply(522)] * 3
    with pytest.raises(requests.HTTPError):
        dl.is_published("https://example.org/b.csv", log=lambda *_: None, backoff=1)
    assert replies == []


def test_a_refused_request_is_raised_at_once(head):
    replies, made, slept = head
    replies.append(Reply(401))
    with pytest.raises(requests.HTTPError):
        dl.is_published("https://example.org/c.csv", log=lambda *_: None)
    assert len(made) == 1 and slept == []


@pytest.mark.parametrize(
    ("out", "today", "expected"),
    [
        ({2027, 2026}, date(2027, 2, 1), [2024, 2025, 2026, 2027]),  # this year's file is out: the window ends with it
        ({2026, 2025}, date(2027, 1, 3), [2023, 2024, 2025, 2026]),  # not yet: it ends with last year's
        ({2025}, date(2027, 1, 3), [2022, 2023, 2024, 2025]),  # even two years back is accepted
    ],
)
def test_the_window_ends_with_the_newest_published_year(out, today, expected):
    asked = []

    def published(year):
        asked.append(year)
        return year in out

    assert dl.rolling_years(published, 4, today=today) == expected
    assert asked == sorted(asked, reverse=True), "newest first, and it stops at the first year that is out"


def test_a_window_with_nothing_published_is_an_error():
    with pytest.raises(RuntimeError, match="2024..2026"):
        dl.rolling_years(lambda year: False, 3, today=date(2026, 6, 1))
