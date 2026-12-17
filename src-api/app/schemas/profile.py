from typing import Any

from pydantic import BaseModel, Field


class Basics(BaseModel):
    name: str | None = None
    title: str | None = None
    email: str | None = None
    phone: str | None = None
    location: str | None = None
    linkedin: str | None = None
    website: str | None = None
    summary: str | None = None
    photo: str | None = None  # URL to uploaded photo


class Skill(BaseModel):
    category: str | None = None
    items: list[str] | None = None


class Experience(BaseModel):
    company: str | None = None
    title: str | None = None
    start_date: str | None = None
    end_date: str | None = None
    current: bool | None = None
    description: str | None = None
    highlights: list[str] | None = None
    # Set by hand to put positions under one employer whatever their names say. Never
    # printed and never sent to a model (app.services.employers).
    employer_group: str | None = Field(default=None, max_length=64)


class Education(BaseModel):
    institution: str | None = None
    degree: str | None = None
    field: str | None = None
    start_date: str | None = None
    end_date: str | None = None
    notes: str | None = None


class Certification(BaseModel):
    name: str | None = None
    issuer: str | None = None
    date_obtained: str | None = None
    expiration: str | None = None
    credential_id: str | None = None


class Project(BaseModel):
    name: str | None = None
    description: str | None = None
    role: str | None = None
    technologies: list[str] | None = None
    outcomes: list[str] | None = None


class Publication(BaseModel):
    title: str | None = None
    venue: str | None = None
    date: str | None = None
    url: str | None = None


class Award(BaseModel):
    title: str | None = None
    issuer: str | None = None
    date: str | None = None
    description: str | None = None


class Volunteer(BaseModel):
    organization: str | None = None
    role: str | None = None
    start_date: str | None = None
    end_date: str | None = None
    description: str | None = None


class LanguageSkill(BaseModel):
    language: str | None = None
    proficiency: str | None = None


class ProfileData(BaseModel):
    basics: Basics | None = None
    skills: list[Skill] | None = None
    experience: list[Experience] | None = None
    education: list[Education] | None = None
    certifications: list[Certification] | None = None
    projects: list[Project] | None = None
    publications: list[Publication] | None = None
    awards: list[Award] | None = None
    volunteer: list[Volunteer] | None = None
    languages: list[LanguageSkill] | None = None


class SynthesizeRequest(BaseModel):
    # The Profile page sends the provider whose chosen model to use. `model` (the
    # model id as Settings stores it) is still accepted from older clients.
    provider: str | None = None
    model: str | None = None
    guidance: str | None = None


class ProfileResponse(BaseModel):
    id: str
    data: ProfileData
    guidance: str | None
    photo_path: str | None = None
    generated_at: str | None
    created_at: str
    updated_at: str
    # Indexes into data.experience: employers in the order to show, positions inside an
    # employer in the order to show. Every index appears once.
    experience_groups: list[list[int]] = []


class ProfileStart(BaseModel):
    """The name a profile is started with by hand; the basics rules check it."""

    name: Any = None


class SectionUpdate(BaseModel):
    """One section as the page opened it (`base`) and as it should be saved (`value`)."""

    # Both are required: a missing `value` must not empty a section. An explicit null is empty.
    base: Any
    value: Any


class RefineRequest(BaseModel):
    provider: str | None = None
    # A blank or missing instruction is answered with a sentence by the endpoint.
    instruction: str = ""


class RefineAcceptRequest(BaseModel):
    """The profile a proposal was made from and the sections it proposes, as received."""

    # Missing is answered with a sentence by the service, not with a list of fields.
    base: Any = None
    sections: Any = None


class PutBackRequest(BaseModel):
    """The profile the page compared the version with, in the shape of `ProfileResponse.data`."""

    base: dict[str, Any]


class ProfileVersionSummary(BaseModel):
    id: str
    reason: str  # what replaced this version: refine, synthesize or put_back
    created_at: str


class ProfileVersionDetail(ProfileVersionSummary):
    data: ProfileData
