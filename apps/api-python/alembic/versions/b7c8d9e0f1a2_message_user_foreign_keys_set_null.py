"""make message sender and recipient nullable with SET NULL foreign keys to users

Revision ID: b7c8d9e0f1a2
Revises: a1b2c3d4e5f6
Create Date: 2026-12-05 00:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b7c8d9e0f1a2"
down_revision: str | Sequence[str] | None = "a1b2c3d4e5f6"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


MESSAGE_USER_COLUMNS = ["sender_id", "recipient_id"]


def drop_existing_user_foreign_keys() -> None:
    # A schema built by SQLModel's create_all already has restrictive, auto-named foreign keys on these
    # columns (messages_ibfk_N in MySQL); one built by the Node migrations has none. Drop whatever exists.
    for fk in sa.inspect(op.get_bind()).get_foreign_keys("messages"):
        if fk["referred_table"] == "users" and fk["constrained_columns"][0] in MESSAGE_USER_COLUMNS:
            op.drop_constraint(fk["name"], "messages", type_="foreignkey")


def upgrade() -> None:
    drop_existing_user_foreign_keys()
    op.alter_column("messages", "sender_id", existing_type=sa.Integer(), nullable=True)
    op.alter_column("messages", "recipient_id", existing_type=sa.Integer(), nullable=True)
    op.create_foreign_key(
        "messages_sender_id_fk", "messages", "users", ["sender_id"], ["id"], ondelete="SET NULL", onupdate="CASCADE"
    )
    op.create_foreign_key(
        "messages_recipient_id_fk",
        "messages",
        "users",
        ["recipient_id"],
        ["id"],
        ondelete="SET NULL",
        onupdate="CASCADE",
    )


def downgrade() -> None:
    op.drop_constraint("messages_recipient_id_fk", "messages", type_="foreignkey")
    op.drop_constraint("messages_sender_id_fk", "messages", type_="foreignkey")
    op.alter_column("messages", "recipient_id", existing_type=sa.Integer(), nullable=False)
    op.alter_column("messages", "sender_id", existing_type=sa.Integer(), nullable=False)
