import json
import re
import uuid
from datetime import datetime, timezone

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.document import Document
from app.schemas.profile import ProfileData
from app.services import employers, llm_service, profile_service

# A profile from a dozen or more documents is a long answer: at typical output
# speeds it takes well over a minute. LiteLLM's timeout covers the whole call.
SYNTHESIS_TIMEOUT_SECONDS = 300

SYSTEM_PROMPT = """You are a professional profile synthesizer. You will receive a collection of professional documents (resumes, project descriptions, certifications, etc.) and must synthesize them into a single unified professional profile.

Return ONLY valid JSON matching this exact structure. Every field is optional — only include sections and fields that are supported by the provided documents. Do not invent information.

{
  "basics": {
    "name": "string",
    "title": "string",
    "email": "string",
    "phone": "string",
    "location": "string",
    "linkedin": "string",
    "website": "string",
    "summary": "string"
  },
  "skills": [{"category": "string", "items": ["string"]}],
  "experience": [{
    "company": "string",
    "title": "string",
    "start_date": "string",
    "end_date": "string",
    "current": true/false,
    "description": "string",
    "highlights": ["string"]
  }],
  "education": [{
    "institution": "string",
    "degree": "string",
    "field": "string",
    "start_date": "string",
    "end_date": "string",
    "notes": "string"
  }],
  "certifications": [{
    "name": "string",
    "issuer": "string",
    "date_obtained": "string",
    "expiration": "string",
    "credential_id": "string"
  }],
  "projects": [{
    "name": "string",
    "description": "string",
    "role": "string",
    "technologies": ["string"],
    "outcomes": ["string"]
  }],
  "publications": [{
    "title": "string",
    "venue": "string",
    "date": "string",
    "url": "string"
  }],
  "awards": [{
    "title": "string",
    "issuer": "string",
    "date": "string",
    "description": "string"
  }],
  "volunteer": [{
    "organization": "string",
    "role": "string",
    "start_date": "string",
    "end_date": "string",
    "description": "string"
  }],
  "languages": [{
    "language": "string",
    "proficiency": "string"
  }]
}

Omit any section entirely if the documents provide no information for it. Do not include empty arrays or objects. Return ONLY the JSON object, no markdown formatting, no explanation."""


def build_prompt(documents: list, guidance: str | None) -> list[dict]:
    """Build the LLM messages from documents and optional guidance."""
    if not documents:
        raise ValueError("No documents available for synthesis")

    doc_texts = []
    for doc in documents:
        doc_texts.append(f"--- Document: {doc.filename} ---\n{doc.parsed_text}")

    user_content = "Here are the professional documents to synthesize:\n\n" + "\n\n".join(doc_texts)

    if guidance:
        user_content += f"\n\nAdditional instructions: {guidance}"

    return [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": user_content},
    ]


def parse_profile_response(response_text: str) -> ProfileData:
    """Parse an LLM response into a ProfileData object."""
    text = response_text.strip()

    # Strip markdown code blocks if present
    code_block_match = re.match(r"```(?:json)?\s*\n?(.*?)\n?\s*```", text, re.DOTALL)
    if code_block_match:
        text = code_block_match.group(1).strip()

    try:
        data = json.loads(text)
    except json.JSONDecodeError as e:
        raise ValueError(f"Invalid JSON in LLM response: {e}") from e

    try:
        return ProfileData(**data)
    except ValidationError as e:
        # Name the fields only: pydantic's own message quotes the values, which come
        # from the user's documents and must not reach the server log.
        fields = ", ".join(".".join(str(p) for p in err["loc"]) for err in e.errors(include_input=False)[:5])
        raise ValueError(f"The AI's profile did not match the expected shape (fields: {fields})") from None


async def synthesize_profile(
    db: AsyncSession,
    user_id: uuid.UUID,
    model: str,
    guidance: str | None,
) -> tuple[ProfileData, object]:
    """Synthesize a profile from the user's documents via LLM."""
    # What is committed now. The result replaces the whole profile, so it is stored only if
    # the profile still is this when the AI call is done (profile_service.write_profile).
    started_from = await profile_service.read_data(db, user_id)

    # Load completed documents
    result = await db.execute(
        select(Document).where(
            Document.user_id == user_id,
            Document.status == "completed",
        )
    )
    documents = result.scalars().all()

    if not documents:
        raise ValueError("No documents available for synthesis")

    messages = build_prompt(documents, guidance)

    # First attempt
    response_text = await llm_service.complete(model, messages, user_id, db, timeout=SYNTHESIS_TIMEOUT_SECONDS)

    try:
        profile_data = parse_profile_response(response_text)
    except ValueError:
        # Retry once with correction instruction
        messages.append({"role": "assistant", "content": response_text})
        messages.append({
            "role": "user",
            "content": "Your response was not valid JSON. Please respond with ONLY valid JSON matching the schema. No markdown, no explanation.",
        })
        response_text = await llm_service.complete(model, messages, user_id, db, timeout=SYNTHESIS_TIMEOUT_SECONDS)
        profile_data = parse_profile_response(response_text)

    # Save to database
    # The data, the guidance and the time are written together, in the transaction that
    # marks the resumes stale; the first synthesis creates the row.
    # A new profile starts without hand-made grouping, whatever the model put in.
    profile_dict = employers.strip_groups(profile_data.model_dump(exclude_none=True))
    profile = await profile_service.replace_generated(
        db, user_id, profile_dict, guidance, datetime.now(timezone.utc), expected=started_from
    )

    return profile_data, profile
