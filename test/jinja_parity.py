"""Render the example pages with Django's Jinja2 backend and compare them to storeys.

Not part of ``npm test`` (Django is not a dependency of the library).

    pip install django jinja2
    python3 test/jinja_parity.py
"""
import json
import pathlib
import re
import subprocess
import sys

import django
from django.conf import settings
from django.urls import include, path, re_path
from jinja2 import Environment

HERE = pathlib.Path(__file__).resolve().parent.parent
RECEIPTS = [
    {"id": 1, "title": "Coffee", "payee": "Blue Bottle", "amount": "4.50", "month": "2026-11",
     "lines": [{"id": 11, "account": 45, "amount": "4.00"}, {"id": 12, "account": 67, "amount": "0.50"}]},
    {"id": 2, "title": "Paper", "payee": "Office Depot", "amount": "12.00", "month": "2026-10",
     "lines": [{"id": 21, "account": 20, "amount": "12.00"}]},
]


def noop(request, **kwargs):
    return None


def url(viewname, *args, **kwargs):
    from django.urls import reverse

    return reverse(viewname, args=args, kwargs=kwargs)


def static(path):
    return "/static/" + path.lstrip("/")


def hashurl(name, **kwargs):
    # Hash routes are not Django paths. The example's only fragment is `#note/<pk>/`.
    if name != "note":
        raise RuntimeError(f"unknown hash route {name}")
    return f"#note/{kwargs['pk']}/"


def csrf_input():
    from markupsafe import Markup

    return Markup('<input type="hidden" name="csrfmiddlewaretoken" value="tok123">')


def environment(**options):
    env = Environment(**options)
    env.globals.update({
        "url": url,
        "hashurl": hashurl,
        "static": static,
        "csrf_input": csrf_input,
        "None": None,
        "True": True,
        "False": False,
    })
    env.tests["none"] = lambda value: value is None
    return env


receipt_urls = (
    [
        path("", noop, name="list"),
        path("batch/", noop, name="batch"),
        path("<int:pk>/edit/", noop, name="edit"),
        path("<int:pk>/splits/", noop, name="splits"),
        path("<int:pk>/", noop, name="detail"),
        re_path(r"^by-month/(?P<year>[0-9]{4})-(?P<month>[0-9]{2})/$", noop, name="by-month"),
    ],
    "receipts",
)
urlpatterns = [
    path("", noop, name="home"),
    path("receipts/", include(receipt_urls)),
]


def norm(html):
    return re.sub(r"\s+", " ", html).strip()


def main():
    settings.configure(
        DEBUG=True,
        ROOT_URLCONF=__name__,
        STATIC_URL="/static/",
        TEMPLATES=[
            {
                "BACKEND": "django.template.backends.jinja2.Jinja2",
                "DIRS": [HERE / "example" / app / "templates" for app in ("app", "receipts")],
                "APP_DIRS": False,
                "OPTIONS": {"environment": f"{__name__}.environment"},
            }
        ],
    )
    django.setup()
    from django.template.loader import render_to_string

    pages = {
        "/": ("app/index.html", {}),
        "/receipts/": ("receipts/list.html", {
            "receipts": RECEIPTS,
            "monthView": False,
            "november": [{**RECEIPTS[0], "occurrence": "november"}],
            "blueBottle": [{**RECEIPTS[0], "occurrence": "payee"}],
        }),
        "/receipts/1/": ("receipts/detail.html", {"receipt": RECEIPTS[0]}),
    }
    row_context = {
        "receipt": RECEIPTS[0],
        "occurrence": "register",
        "editing": False,
        "splitsOpen": False,
        "draft": {"payee": "Blue Bottle"},
        "formId": "receipt-1-register",
    }
    rendered = json.loads(subprocess.check_output(["node", str(HERE / "test" / "render_pages.js")]))
    ok = True
    for url_path, (name, context) in pages.items():
        django_html = norm(render_to_string(name, context))
        storeys_html = norm(rendered[url_path])
        same = django_html == storeys_html
        ok = ok and same
        print(f"{url_path:16} {'same' if same else 'DIFFERENT'}")
        if not same:
            print("  django: ", django_html)
            print("  storeys:", storeys_html)
    django_row = norm(render_to_string("receipts/row.html", row_context))
    storeys_row = json.loads(subprocess.check_output(["node", str(HERE / "test" / "render_row.js")]))
    same_row = django_row == norm(storeys_row)
    ok = ok and same_row
    print(f"{'row.html':16} {'same' if same_row else 'DIFFERENT'}")
    if not same_row:
        print("  django: ", django_row)
        print("  storeys:", norm(storeys_row))
    include_ok = check_includes()
    return 0 if ok and include_ok else 1


def check_includes():
    from jinja2 import DictLoader, Environment

    sources = {
        "optional.html": 'A{% include "absent.html" ignore missing %}B',
        "required.html": '{% include "absent.html" %}',
        "present.html": 'A{% include "part.html" ignore missing %}B',
        "part.html": "part",
        "broken-parent.html": '{% include "broken.html" ignore missing %}',
        "broken.html": "{{ boom() }}",
    }

    def boom():
        raise RuntimeError("broken include")

    jinja = Environment(loader=DictLoader(sources))
    jinja.globals["boom"] = boom
    storeys = json.loads(subprocess.check_output(["node", str(HERE / "test" / "render_includes.js")]))
    ok = True
    for name, expect in (
        ("optional.html", "AB"),
        ("present.html", "ApartB"),
    ):
        same = jinja.get_template(name).render() == expect and storeys[name] == expect
        ok = ok and same
        print(f"{name:16} {'same' if same else 'DIFFERENT'}")
    for name in ("required.html", "broken-parent.html"):
        django_failed = False
        try:
            jinja.get_template(name).render()
        except Exception:
            django_failed = True
        same = django_failed and storeys[name] == "error"
        ok = ok and same
        print(f"{name:16} {'same' if same else 'DIFFERENT'}")
    return ok


if __name__ == "__main__":
    sys.exit(main())
