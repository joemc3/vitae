import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, Integer, String, Text, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.user import Base


class Site(Base):
    __tablename__ = "sites"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    profile_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("profiles.id"), nullable=False
    )
    job_posting_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("job_postings.id", ondelete="SET NULL"), nullable=True
    )
    slug: Mapped[str] = mapped_column(String(100), unique=True, nullable=False)
    type: Mapped[str] = mapped_column(String(20), nullable=False)
    theme: Mapped[str] = mapped_column(String(50), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="queued")
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    output_path: Mapped[str] = mapped_column(String(500), nullable=False)
    # True when a model wrote its text: a targeted site that was tailored, or a portfolio made from
    # chosen documents (the scope call's answer would differ next time). False for a targeted site
    # built from the whole profile because no model was set up. Null for a portfolio of the whole
    # profile and for sites made before this. Written with the text, so it says whose words the
    # stored text is, also after a Regenerate that failed.
    tailored: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    # What the site was built from: the shape of a profile after tailoring, without basics.photo.
    # Null for a site made before contents were kept.
    content: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    content_saved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # 'content': the next build uses `content` and makes no AI call.
    build_from: Mapped[str] = mapped_column(String(10), nullable=False, default="profile", server_default="profile")
    # Made from chosen documents only (migration 015). `documents` is the choice, [{id, name}];
    # null: the whole profile. `source` is what the scope call made of them, in the shape of a
    # profile, and `source_read_at` the database's clock when the profile that went into it was
    # read. An explicit None is SQL NULL, not JSON null: null means "not made yet".
    documents: Mapped[list | None] = mapped_column(JSONB(none_as_null=True), nullable=True)
    source: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True), nullable=True)
    source_read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    left_out: Mapped[list | None] = mapped_column(JSONB(none_as_null=True), nullable=True)
    generated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    __table_args__ = (
        Index(
            "ix_sites_one_portfolio_per_user",
            "user_id",
            unique=True,
            postgresql_where=(type == "portfolio"),
        ),
    )
