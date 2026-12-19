"""Resumes and sites keep their own content; output_versions

A resume's text and a site's text become something the app can open: a revision number,
the revision the PDF shows, when the person last saved, and (sites) the content a build
used. `output_versions` holds what a resume or a site was before something replaced it.

Every new not-null column has a server default, because the older image inserts rows
without naming them. No row is rewritten. The downgrade drops the table and the columns:
own changes to sites are lost; resumes keep their last text (`tailored_content`).

Revision ID: 014
Revises: 013
Create Date: 2026-12-18
"""
from typing import Sequence, Union

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "014"
down_revision: Union[str, None] = "013"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("resumes", sa.Column("revision", sa.Integer(), server_default="0", nullable=False))
    op.add_column("resumes", sa.Column("pdf_revision", sa.Integer(), server_default="0", nullable=False))
    op.add_column("resumes", sa.Column("content_saved_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("resumes", sa.Column("render_asked_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("resumes", sa.Column("render_error", sa.Text(), nullable=True))

    op.add_column("sites", sa.Column("content", postgresql.JSONB(astext_type=sa.Text()), nullable=True))
    op.add_column("sites", sa.Column("revision", sa.Integer(), server_default="0", nullable=False))
    op.add_column("sites", sa.Column("content_saved_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("sites", sa.Column("build_from", sa.String(10), server_default="profile", nullable=False))

    op.create_table(
        "output_versions",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("resume_id", sa.UUID(), nullable=True),
        sa.Column("site_id", sa.UUID(), nullable=True),
        sa.Column("content", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["resume_id"], ["resumes.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["site_id"], ["sites.id"], ondelete="CASCADE"),
        sa.CheckConstraint("num_nonnulls(resume_id, site_id) = 1", name="ck_output_versions_one_owner"),
    )
    op.create_index("ix_output_versions_resume_id_created_at", "output_versions", ["resume_id", "created_at"])
    op.create_index("ix_output_versions_site_id_created_at", "output_versions", ["site_id", "created_at"])


def downgrade() -> None:
    op.drop_index("ix_output_versions_site_id_created_at", table_name="output_versions")
    op.drop_index("ix_output_versions_resume_id_created_at", table_name="output_versions")
    op.drop_table("output_versions")

    for column in ("build_from", "content_saved_at", "revision", "content"):
        op.drop_column("sites", column)
    for column in ("render_error", "render_asked_at", "content_saved_at", "pdf_revision", "revision"):
        op.drop_column("resumes", column)
