"""Resumes and sites may be made from chosen documents only

`documents` is the choice ([{id, name}], no foreign key: a name outlives its document),
`source` what one AI call made of those documents in the shape of a profile,
`source_read_at` the database's clock when the profile that went into it was read, and
`left_out` what the profile has that the documents do not support. All are null for
everything made so far, which reads as "the whole profile". Nothing has a default and no row
is rewritten, so the older image's inserts still work. The downgrade drops the columns:
what was made stays and looks as if it were made from the whole profile.

Revision ID: 015
Revises: 014
Create Date: 2026-12-18
"""
from typing import Sequence, Union

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "015"
down_revision: Union[str, None] = "014"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

TABLES = ("resumes", "sites")
COLUMNS = ("documents", "source", "source_read_at", "left_out")


def upgrade() -> None:
    for table in TABLES:
        op.add_column(table, sa.Column("documents", postgresql.JSONB(astext_type=sa.Text()), nullable=True))
        op.add_column(table, sa.Column("source", postgresql.JSONB(astext_type=sa.Text()), nullable=True))
        op.add_column(table, sa.Column("source_read_at", sa.DateTime(timezone=True), nullable=True))
        op.add_column(table, sa.Column("left_out", postgresql.JSONB(astext_type=sa.Text()), nullable=True))


def downgrade() -> None:
    for table in TABLES:
        for column in reversed(COLUMNS):
            op.drop_column(table, column)
