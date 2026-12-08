import importlib.util
from pathlib import Path

import pytest

REVISION = Path(__file__).parent.parent / "alembic" / "versions" / "b7c8d9e0f1a2_message_user_foreign_keys_set_null.py"


class FakeOp:
    def __init__(self):
        self.calls = []

    def get_bind(self):
        return None

    def __getattr__(self, name):
        return lambda *args, **kwargs: self.calls.append((name, args, kwargs))


@pytest.fixture
def revision(monkeypatch):
    spec = importlib.util.spec_from_file_location("message_user_foreign_keys_set_null", REVISION)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    op = FakeOp()
    monkeypatch.setattr(module, "op", op)
    return module, op


def use_existing_foreign_keys(monkeypatch, module, foreign_keys):
    class FakeInspector:
        def get_foreign_keys(self, table):
            assert table == "messages"
            return foreign_keys

    monkeypatch.setattr(module.sa, "inspect", lambda bind: FakeInspector())


def test_upgrade_drops_create_all_foreign_keys_before_adding_set_null(monkeypatch, revision):
    module, op = revision
    use_existing_foreign_keys(
        monkeypatch,
        module,
        [
            {"name": "messages_ibfk_1", "constrained_columns": ["sender_id"], "referred_table": "users"},
            {"name": "messages_ibfk_2", "constrained_columns": ["recipient_id"], "referred_table": "users"},
        ],
    )

    module.upgrade()

    names = [name for name, _, _ in op.calls]
    assert op.calls[:2] == [
        ("drop_constraint", ("messages_ibfk_1", "messages"), {"type_": "foreignkey"}),
        ("drop_constraint", ("messages_ibfk_2", "messages"), {"type_": "foreignkey"}),
    ]
    assert names[2:] == ["alter_column", "alter_column", "create_foreign_key", "create_foreign_key"]


def test_upgrade_leaves_unrelated_foreign_keys(monkeypatch, revision):
    module, op = revision
    use_existing_foreign_keys(
        monkeypatch,
        module,
        [
            {"name": "messages_thread_fk", "constrained_columns": ["thread_id"], "referred_table": "threads"},
            {"name": "messages_other_fk", "constrained_columns": ["sender_id"], "referred_table": "accounts"},
        ],
    )

    module.upgrade()

    assert "drop_constraint" not in [name for name, _, _ in op.calls]


def test_upgrade_adds_nullable_columns_with_set_null_foreign_keys(monkeypatch, revision):
    module, op = revision
    use_existing_foreign_keys(monkeypatch, module, [])

    module.upgrade()

    alters = [(args[1], kwargs["nullable"]) for name, args, kwargs in op.calls if name == "alter_column"]
    assert alters == [("sender_id", True), ("recipient_id", True)]
    fks = [(args[0], args[3], kwargs["ondelete"]) for name, args, kwargs in op.calls if name == "create_foreign_key"]
    assert fks == [
        ("messages_sender_id_fk", ["sender_id"], "SET NULL"),
        ("messages_recipient_id_fk", ["recipient_id"], "SET NULL"),
    ]
