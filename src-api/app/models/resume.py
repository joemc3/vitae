import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, Text, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.user import Base


class Resume(Base):
    __tablename__ = "resumes"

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
    theme: Mapped[str] = mapped_column(String(50), nullable=False)
    page_target: Mapped[int] = mapped_column(Integer, nullable=False, default=2)
    actual_pages: Mapped[int | None] = mapped_column(Integer, nullable=True)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="queued")
    file_path: Mapped[str | None] = mapped_column(String(500), nullable=True)
    tailored_content: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    stale: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    generated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # `tailored_content` is the resume's own text. `revision` goes up with every stored change
    # of it; `pdf_revision` is the revision the PDF on disk shows. Revision 0: made before
    # contents were kept (its basics were never stored).
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    pdf_revision: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    content_saved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    render_asked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    render_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Made from chosen documents only (migration 015). `documents` is the choice, [{id, name}];
    # null: the whole profile. `source` is what the scope call made of them, in the shape of a
    # profile, and `source_read_at` the database's clock when the profile that went into it was
    # read. An explicit None is SQL NULL, not JSON null: null means "not made yet".
    documents: Mapped[list | None] = mapped_column(JSONB(none_as_null=True), nullable=True)
    source: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True), nullable=True)
    source_read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    left_out: Mapped[list | None] = mapped_column(JSONB(none_as_null=True), nullable=True)
