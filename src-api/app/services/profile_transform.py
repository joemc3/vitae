"""Transform DB profile data to the generator's PortfolioData contract."""

from app.services import employers


def transform_profile_for_generator(
    profile_data: dict,
    theme: str,
    site_type: str,
    job_posting: dict | None = None,
    has_resume: bool = False,
    photo: str | None = None,
    paths: bool = False,
) -> dict:
    """Convert the DB profile schema to the generator's PortfolioData shape.

    `photo` is the address of the person's uploaded photo as the page will find it. A
    photo address stored in basics.photo is never published: anyone can type one there.

    `paths` is for the editing view only. Besides the same data every object a page prints
    from (the profile, the contact, a work group and each position, each entry of the nine
    lists) gets a `marks`: where it stands in the content (`item`), and for each field that
    is there in the content (a text, the empty one too, or a list) the content's path of it
    (`fields`). The generator's names are not the content's (`responsibilities` is
    `highlights`), and the transform turns a missing field and an empty one into the same
    "", so the page learns the difference from here. Paths use the stored list's own
    indexes, before anything that is not an entry is left out. Without `paths` (every build)
    there is no `marks` anywhere.
    """
    basics = profile_data.get("basics") or {}
    raw_experience = profile_data.get("experience")
    # Entries from a model may be anything: what is not a work entry is left out.
    experience = [e for e in raw_experience if isinstance(e, dict)] if isinstance(raw_experience, list) else []

    result = {
        "profile": {
            "fullName": basics.get("name") or "",
            "title": basics.get("title") or "",
            "summary": basics.get("summary"),
            "photo": photo,
            "location": basics.get("location"),
        },
        "contact": {
            "email": basics.get("email"),
            "phone": basics.get("phone"),
            "website": basics.get("website"),
            "socialLinks": _build_social_links(basics),
        },
        "workExperience": [_transform_experience(e) for e in experience],
        "workExperienceGroups": _experience_groups(raw_experience, paths),
        "projects": [
            _transform_project(p) for p in (profile_data.get("projects") or [])
        ],
        "education": [
            _transform_education(e) for e in (profile_data.get("education") or [])
        ],
        "skills": profile_data.get("skills") or [],
        "certifications": [
            _transform_certification(c)
            for c in (profile_data.get("certifications") or [])
        ],
        "publications": profile_data.get("publications") or [],
        "awards": profile_data.get("awards") or [],
        "volunteer": [
            _transform_volunteer(v) for v in (profile_data.get("volunteer") or [])
        ],
        "languages": profile_data.get("languages") or [],
        "theme": {"name": theme},
        "siteType": site_type,
        "jobPosting": job_posting,
        "hasResume": has_resume,
    }
    if paths:
        _add_marks(result, profile_data)
    return result


def _build_social_links(basics: dict) -> list[dict]:
    links = []
    if basics.get("linkedin"):
        links.append({"platform": "LinkedIn", "url": basics["linkedin"]})
    return links


def _transform_experience(exp: dict) -> dict:
    end_date = exp.get("end_date") or ("Present" if exp.get("current") else "")
    return {
        "company": exp.get("company") or "",
        "location": exp.get("location"),
        "title": exp.get("title") or "",
        "startDate": exp.get("start_date") or "",
        "endDate": end_date,
        "responsibilities": exp.get("highlights") or [],
    }


def _experience_groups(raw_experience: object, paths: bool = False) -> list[dict]:
    """The positions grouped by employer, in the order to show them.

    employer_group decides the grouping but is never written out: the page cannot print it.
    Which position carries the heading and which print a company of their own is
    `employers.layout`'s, the resume's too. With `paths` a position emptied of its company
    under a heading that has a name prints its own (empty) place, and each group and
    position gets its `marks`.
    """
    groups = []
    for one in employers.layout(raw_experience, paths):
        positions = []
        for i in one["order"]:
            position = {
                **_transform_experience(raw_experience[i]),
                "showCompany": one["show"][i] or one["empty"][i],
            }
            if paths:
                position["marks"] = _marks(raw_experience[i], "experience", i, _EXPERIENCE_FIELDS, end_present=True)
            positions.append(position)
        group = {"company": one["company"], "positions": positions}
        if paths:
            group["marks"] = _group_marks(one)
        groups.append(group)
    return groups


def _group_marks(one: dict) -> dict:
    """The marks of an employer: its positions, and where its heading is typed."""
    fields, shared = {}, {}
    if one["named"] is not None:
        fields["company"] = f"experience.{one['named']}.company"
        if one["shares"]:
            shared["company"] = [f"experience.{i}.company" for i in one["shares"]]
    elif one["empty_heading"] is not None:
        fields["company"] = f"experience.{one['empty_heading']}.company"
        if one["empty_shares"]:
            shared["company"] = [f"experience.{i}.company" for i in one["empty_shares"]]
    marks = {"company": " ".join(str(i) for i in one["indexes"]), "fields": fields}
    if shared:
        marks["shared"] = shared
    return marks


# The generator's name of a field -> the content's. A field that is printed with no place
# of its own to edit (a position's location, a project's url, the LinkedIn link) is not here.
_EXPERIENCE_FIELDS = {
    "title": "title",
    "company": "company",
    "startDate": "start_date",
    "endDate": "end_date",
    "responsibilities": "highlights",
}
_PROJECT_FIELDS = {
    "name": "name",
    "description": "description",
    "role": "role",
    "technologies": "technologies",
    "outcomes": "outcomes",
}
_EDUCATION_FIELDS = {
    "institution": "institution",
    "degree": "degree",
    "fieldOfStudy": "field",
    "startDate": "start_date",
    "endDate": "end_date",
    "notes": "notes",
}
_SKILL_FIELDS = {"category": "category", "items": "items"}
_CERTIFICATION_FIELDS = {
    "name": "name",
    "issuer": "issuer",
    "dateObtained": "date_obtained",
    "expiration": "expiration",
    "credentialId": "credential_id",
}
_PUBLICATION_FIELDS = {"title": "title", "venue": "venue", "date": "date"}
_AWARD_FIELDS = {"title": "title", "issuer": "issuer", "date": "date", "description": "description"}
_VOLUNTEER_FIELDS = {
    "organization": "organization",
    "role": "role",
    "startDate": "start_date",
    "endDate": "end_date",
    "description": "description",
}
_LANGUAGE_FIELDS = {"language": "language", "proficiency": "proficiency"}

_SECTION_FIELDS = {
    "projects": _PROJECT_FIELDS,
    "education": _EDUCATION_FIELDS,
    "skills": _SKILL_FIELDS,
    "certifications": _CERTIFICATION_FIELDS,
    "publications": _PUBLICATION_FIELDS,
    "awards": _AWARD_FIELDS,
    "volunteer": _VOLUNTEER_FIELDS,
    "languages": _LANGUAGE_FIELDS,
}


def _marks(entry: dict, section: str, index: int | None, names: dict[str, str], end_present: bool = False) -> dict:
    """`fields` of one object: the content's path of each field that is there.

    A field is there when its value is a text (the empty one too) or a list. A position that
    is `current` with no end date prints "Present" for the end date, so that is there too
    (`end_present`: only work entries have `current`).
    """
    place = section if index is None else f"{section}.{index}"
    fields = {}
    for generator_name, content_name in names.items():
        value = entry.get(content_name)
        if isinstance(value, (str, list)) or (
            end_present and content_name == "end_date" and entry.get("current") is True
        ):
            fields[generator_name] = f"{place}.{content_name}"
    marks = {"fields": fields}
    if index is not None:
        marks["item"] = place
    return marks


def _add_marks(result: dict, profile_data: dict) -> None:
    """Puts `marks` on the profile, the contact and each entry of the nine lists (not on the flat workExperience)."""
    basics = profile_data.get("basics")
    basics = basics if isinstance(basics, dict) else {}
    result["profile"]["marks"] = _marks(
        basics, "basics", None, {"fullName": "name", "title": "title", "summary": "summary", "location": "location"}
    )
    result["contact"]["marks"] = _marks(basics, "basics", None, {"email": "email", "phone": "phone", "website": "website"})
    for section, names in _SECTION_FIELDS.items():
        stored = profile_data.get(section)
        if not isinstance(stored, list):
            continue
        result[section] = list(result[section])  # a list passed through as stored is not written to
        for index, (shown, entry) in enumerate(zip(result[section], stored)):
            if not isinstance(entry, dict):
                continue
            if shown is entry:  # passed through as stored: marked on a copy
                shown = result[section][index] = {**entry}
            shown["marks"] = _marks(entry, section, index, names)


def _transform_project(proj: dict) -> dict:
    return {
        "name": proj.get("name") or "",
        "description": proj.get("description") or "",
        "role": proj.get("role"),
        "technologies": proj.get("technologies") or [],
        "outcomes": proj.get("outcomes") or [],
        "url": proj.get("url"),
    }


def _transform_education(edu: dict) -> dict:
    return {
        "institution": edu.get("institution") or "",
        "degree": edu.get("degree") or "",
        "fieldOfStudy": edu.get("field"),
        "startDate": edu.get("start_date"),
        "endDate": edu.get("end_date") or "",
        "notes": edu.get("notes"),
    }


def _transform_certification(cert: dict) -> dict:
    return {
        "name": cert.get("name") or "",
        "issuer": cert.get("issuer"),
        "dateObtained": cert.get("date_obtained"),
        "expiration": cert.get("expiration"),
        "credentialId": cert.get("credential_id"),
    }


def _transform_volunteer(vol: dict) -> dict:
    return {
        "organization": vol.get("organization") or "",
        "role": vol.get("role"),
        "startDate": vol.get("start_date"),
        "endDate": vol.get("end_date"),
        "description": vol.get("description"),
    }
