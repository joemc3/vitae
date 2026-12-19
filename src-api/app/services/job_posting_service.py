import unicodedata
import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.job_posting import JobPosting
from app.services.section_rules import clean_text

MAX_NAME = 255
MAX_URL = 2048

LABELS = {"title": "job title", "company": "company name", "description": "description"}


class InvalidPosting(ValueError):
    """What cannot be saved, as a sentence for a person that names the field."""


def _clean_json(value):
    if isinstance(value, str):
        return clean_text(value)
    if isinstance(value, list):
        return [_clean_json(v) for v in value]
    if isinstance(value, dict):
        return {clean_text(k): _clean_json(v) for k, v in value.items()}
    return value


def clean_fields(fields: dict) -> dict:
    """Texts trimmed and without NUL or half an emoji; raises InvalidPosting for what the database would refuse.

    Only the fields that are in `fields` are looked at, so an update checks what it sends.
    """
    out = dict(fields)
    for name in ("title", "company", "description"):
        if name in out and out[name] is not None:
            out[name] = clean_text(out[name])
            # A space of no width is no name either.
            if all(unicodedata.category(c)[0] in "CZ" for c in out[name]):
                raise InvalidPosting(f"The {LABELS[name]} is blank. Fill it in, then save again.")
            if name != "description" and len(out[name]) > MAX_NAME:
                raise InvalidPosting(f"The {LABELS[name]} is too long: use at most {MAX_NAME} characters.")
    for name in ("source_url", "raw_text"):
        if out.get(name) is not None:
            out[name] = clean_text(out[name]) or None
    if out.get("source_url") and len(out["source_url"]) > MAX_URL:
        raise InvalidPosting(f"The web address is too long: use at most {MAX_URL} characters.")
    if out.get("requirements") is not None:
        out["requirements"] = _clean_json(out["requirements"])
    return out


async def create_job_posting(
    db: AsyncSession,
    user_id: uuid.UUID,
    title: str,
    company: str,
    description: str,
    source_url: str | None = None,
    raw_text: str | None = None,
    requirements: dict | None = None,
) -> JobPosting:
    fields = clean_fields({
        "title": title,
        "company": company,
        "description": description,
        "source_url": source_url,
        "raw_text": raw_text,
        "requirements": requirements,
    })
    posting = JobPosting(user_id=user_id, **fields)
    db.add(posting)
    await db.commit()
    await db.refresh(posting)
    return posting


async def get_job_posting(
    db: AsyncSession, posting_id: uuid.UUID, user_id: uuid.UUID
) -> JobPosting | None:
    result = await db.execute(
        select(JobPosting).where(
            JobPosting.id == posting_id, JobPosting.user_id == user_id
        )
    )
    return result.scalar_one_or_none()


async def list_job_postings(
    db: AsyncSession, user_id: uuid.UUID
) -> list[JobPosting]:
    result = await db.execute(
        select(JobPosting)
        .where(JobPosting.user_id == user_id)
        .order_by(JobPosting.created_at.desc())
    )
    return result.scalars().all()


async def update_job_posting(
    db: AsyncSession,
    posting_id: uuid.UUID,
    user_id: uuid.UUID,
    **fields,
) -> JobPosting | None:
    fields = clean_fields(fields)
    posting = await get_job_posting(db, posting_id, user_id)
    if posting is None:
        return None

    for key, value in fields.items():
        if value is not None:
            setattr(posting, key, value)

    await db.commit()
    await db.refresh(posting)
    return posting


async def delete_job_posting(
    db: AsyncSession, posting_id: uuid.UUID, user_id: uuid.UUID
) -> bool:
    posting = await get_job_posting(db, posting_id, user_id)
    if posting is None:
        return False

    await db.delete(posting)
    await db.commit()
    return True
