"""Add sites.tailored

Whether a targeted site was tailored to its posting by a model (true) or built from the
whole profile because no model was set up (false). Null for portfolios and for sites made
before this. The downgrade drops the column.

Revision ID: 013
Revises: 012
Create Date: 2026-12-16
"""
from typing import Sequence, Union

import sqlalchemy as sa

from alembic import op

revision: str = "013"
down_revision: Union[str, None] = "012"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("sites", sa.Column("tailored", sa.Boolean(), nullable=True))


def downgrade() -> None:
    op.drop_column("sites", "tailored")
