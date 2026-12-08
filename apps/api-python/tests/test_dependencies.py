import re
import tomllib
from pathlib import Path

PYPROJECT = tomllib.loads((Path(__file__).parent.parent / "pyproject.toml").read_text())
RUNTIME = PYPROJECT["project"]["dependencies"]
DEV = PYPROJECT["dependency-groups"]["dev"]


def names(requirements):
    return {re.split(r"[<>=!~\[ ]", requirement, maxsplit=1)[0].lower() for requirement in requirements}


def test_tooling_is_not_a_runtime_dependency():
    tooling = {"pipreqs", "yarg", "docopt", "fastapi-cloud-cli", "sentry-sdk"}
    assert names(RUNTIME) & tooling == set()


def test_tooling_is_in_the_dev_group():
    assert {"pipreqs", "fastapi-cloud-cli"} <= names(DEV)


def test_only_the_driver_database_py_uses_is_installed():
    assert "pymysql" in names(RUNTIME)
    assert "mysql-connector-python" not in names(RUNTIME)


def test_runtime_dependencies_use_lower_bounds_not_exact_pins():
    pinned = [requirement for requirement in RUNTIME if "==" in requirement]
    assert pinned == []
