"""Create profile_versions table

The profile as it was before an accepted proposal, a synthesis or a put back replaced it.
Nothing existing is altered; the downgrade drops the index and the table (and the kept
versions with them, not the profile).

Revision ID: 012
Revises: 011
Create Date: 2026-12-16
"""
from typing import Sequence, Union

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "012"
down_revision: Union[str, None] = "011"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "profile_versions",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("data", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
    )
    op.create_index("ix_profile_versions_user_id_created_at", "profile_versions", ["user_id", "created_at"])


def downgrade() -> None:
    op.drop_index("ix_profile_versions_user_id_created_at", table_name="profile_versions")
    op.drop_table("profile_versions")
