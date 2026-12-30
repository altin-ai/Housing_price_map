"""fr-dvf adapter: which sale years a build covers."""
from __future__ import annotations

from datetime import date

from housemap.datasets import fr_dvf


def test_the_default_window_is_the_newest_three_years_etalab_has_published():
    asked = []

    def published(url):
        asked.append(url)
        return "/2025/" in url or "/2024/" in url

    # DVF of a year appears in spring: at the end of 2026 the 2026 file is not there yet, so the window stays on 2025
    assert fr_dvf.default_years(published=published, today=date(2026, 12, 30)) == [2023, 2024, 2025]
    assert asked == [fr_dvf.URL.format(year=2026), fr_dvf.URL.format(year=2025)]
    assert fr_dvf.default_years(published=lambda url: True, today=date(2027, 6, 1)) == [2025, 2026, 2027]
