import json
import re
import uuid
from pathlib import Path

from jinja2 import Environment, FileSystemLoader, Undefined
from markupsafe import Markup, escape

from app.services import content_rules, employers

TEMPLATES_DIR = Path(__file__).parent.parent / "templates" / "resume"

VALID_THEMES = ["plain", "onyx", "coral", "serene", "jade", "quartz"]

GENERAL_SYSTEM_PROMPT = """You are a professional resume writer. You will receive a person's professional profile. Your task is to produce resume content — concise, impactful, and formatted for a professional resume PDF.

Guidelines:
- Write a strong professional summary (2-3 sentences)
- Convert experience descriptions into concise achievement-oriented bullets
- Write one experience entry per position, with the company name exactly as given
- Use strong action verbs and quantify results where possible
- Prioritize content by impact and relevance
- Include only the most important items — a resume is not a comprehensive list
- Target content density for the specified page count

Return ONLY valid JSON with this structure:
{
  "summary": "Professional summary text",
  "experience": [{"company": "", "title": "", "start_date": "", "end_date": null, "bullets": [""]}],
  "skills": [{"category": "", "items": [""]}],
  "education": [{"institution": "", "degree": "", "end_date": ""}],
  "certifications": [{"name": "", "issuer": "", "date": ""}],
  "projects": [{"name": "", "description": "", "technologies": [""]}],
  "publications": [{"title": "", "venue": "", "date": ""}],
  "awards": [{"title": "", "issuer": "", "date": ""}],
  "languages": [{"language": "", "proficiency": ""}]
}

Omit empty arrays. No markdown, no explanation — JSON only."""

TARGETED_SYSTEM_PROMPT = """You are a professional resume writer specializing in targeted resumes. You will receive a person's professional profile AND a specific job posting. Your task is to produce resume content tailored to that role.

Guidelines:
- Rewrite the summary to address the specific role and company
- Reorder experience to lead with the most relevant positions
- Keep one experience entry per position, with the company name exactly as given
- Rephrase bullets to emphasize skills and achievements matching the job requirements
- Surface matching skills prominently, de-emphasize irrelevant ones
- Drop content that isn't relevant to the target role
- Do NOT invent information — only restructure and rewrite what exists
- Target content density for the specified page count

Return ONLY valid JSON with the same structure as a general resume. No markdown, no explanation — JSON only."""


def build_general_prompt(profile_data: dict, page_target: int) -> list[dict]:
    """Build LLM messages for general resume content generation."""
    profile_data = employers.strip_groups(profile_data)
    user_content = (
        f"## Professional Profile\n\n{json.dumps(profile_data, indent=2)}\n\n"
        f"## Instructions\n\n"
        f"Produce resume content targeting {page_target} page{'s' if page_target > 1 else ''}. "
        f"Calibrate the amount of content accordingly — {'be very concise, only the essentials' if page_target == 1 else 'include detail proportional to the page budget'}."
    )
    return [
        {"role": "system", "content": GENERAL_SYSTEM_PROMPT},
        {"role": "user", "content": user_content},
    ]


def build_targeted_prompt(profile_data: dict, job_posting: dict, page_target: int) -> list[dict]:
    """Build LLM messages for targeted resume content generation."""
    profile_data = employers.strip_groups(profile_data)
    user_content = (
        f"## Professional Profile\n\n{json.dumps(profile_data, indent=2)}\n\n"
        f"## Target Job Posting\n\n"
        f"Title: {job_posting.get('title', 'Unknown')}\n"
        f"Company: {job_posting.get('company', 'Unknown')}\n"
        f"Description: {job_posting.get('description', '')}\n"
        f"Requirements: {json.dumps(job_posting.get('requirements', {}), indent=2)}\n\n"
        f"## Instructions\n\n"
        f"Produce resume content targeting {page_target} page{'s' if page_target > 1 else ''}, "
        f"tailored specifically for this role at {job_posting.get('company', 'the company')}."
    )
    return [
        {"role": "system", "content": TARGETED_SYSTEM_PROMPT},
        {"role": "user", "content": user_content},
    ]


def build_trim_prompt(resume_content: dict, actual_pages: int, target_pages: int) -> list[dict]:
    """Build a follow-up prompt to trim content that overflowed the page target.

    The person's own details (`basics`) and the grouping of employers are ours: the model
    never sees them, and `content_from_answer` puts them back after its answer.
    """
    resume_content = employers.strip_groups({k: v for k, v in resume_content.items() if k != "basics"})
    return [
        {"role": "system", "content": GENERAL_SYSTEM_PROMPT},
        {
            "role": "assistant",
            "content": json.dumps(resume_content, indent=2),
        },
        {
            "role": "user",
            "content": (
                f"The rendered resume is {actual_pages} pages but the target is {target_pages} pages. "
                f"Condense the content to fit {target_pages} page{'s' if target_pages > 1 else ''}: "
                f"cut less important items, tighten bullets, remove optional sections. "
                f"Return the trimmed JSON in the same format."
            ),
        },
    ]


def parse_resume_content(text: str) -> dict:
    """Parse resume content JSON from LLM response, stripping markdown if present."""
    text = text.strip()
    code_block_match = re.match(r"```(?:json)?\s*\n?(.*?)\n?\s*```", text, re.DOTALL)
    if code_block_match:
        text = code_block_match.group(1).strip()

    try:
        return json.loads(text)
    except json.JSONDecodeError as e:
        raise ValueError(f"Invalid JSON in LLM response: {e}") from e


class NoUsableAnswer(ValueError):
    """The model's answer holds no resume text. Its message says nothing of the person."""


def _complete(content: dict, profile_data: object) -> dict:
    """`content` (normalised, no basics) with the profile's grouping, then the profile's basics."""
    profile = profile_data if isinstance(profile_data, dict) else {}
    content = dict(content)
    if "experience" in content:
        # [] and not None: a group the model made up goes also when the profile has no positions.
        original = profile.get("experience")
        content["experience"] = employers.with_groups_from(
            content["experience"], original if isinstance(original, list) else []
        )
    basics = content_rules.normalise("resume", {"basics": profile.get("basics")}).get("basics")
    return {"basics": basics, **content} if basics else content


ONLY_SOURCE = (
    "Use only what this profile says. Add no employer, degree, certificate, project, language or skill "
    "that is not in it, and leave out a section it has nothing for."
)


def with_only_source(messages: list[dict]) -> list[dict]:
    """The messages with that rule added, for a resume made from chosen documents only."""
    system, *rest = messages
    return [{**system, "content": f"{system['content']}\n\n{ONLY_SOURCE}"}, *rest]


def _alike(name: str, known: set[str]) -> bool:
    """The same name, or one holding the other as whole words ("Tarnby College, Denmark")."""
    return bool(name) and any(f" {name} " in f" {k} " or f" {k} " in f" {name} " for k in known)


def _positions_and_degrees(kept: dict, source: dict, posting_company: str | None, kind: str) -> int:
    """Take from `kept` the positions and degrees that neither name is like one of the source's, and
    a position at the posting's company that the source does not have. Returns how many."""
    dropped = 0
    posting = employers.normalise_company(posting_company)
    for section, place, title in (("experience", "company", "title"), ("education", "institution", "degree")):
        known = [e for e in source.get(section) or [] if isinstance(e, dict)]
        entries = content_rules.normalise(kind, {section: kept.get(section)}).get(section)
        if not entries:
            continue  # nothing that can be read: `lost_sections` says so
        places = {employers.normalise_company(e.get(place)) for e in known} - {""}
        # A resume has no place for the field of a degree: "BSc", "Physics" is written "BSc Physics".
        titles = {employers.normalise_text(f"{e.get(title) or ''} {e.get('field') or ''}") for e in known} - {""}
        true = []
        for entry in entries:
            at, of = employers.normalise_company(entry.get(place)), employers.normalise_text(entry.get(title))
            if _alike(at, places) or (_alike(of, titles) and not (section == "experience" and at and at == posting)):
                true.append(entry)
        dropped += len(entries) - len(true)
        kept[section] = true
    return dropped


def only_from_source(
    answer: object, source: dict, posting_company: str | None = None, kind: str = "resume"
) -> tuple[object, int]:
    """The answer without what a model made up beside the source, and how many things that were.

    For chosen documents only. A section the source has nothing for goes (the summary is
    always written, and skills may be drawn from what a position says). So does a position or
    education of which neither name is like one of the source's, and a position at the
    posting's company that the source does not have, whatever its title. It leans to keeping.
    `kind` "site" is for a site's tailored profile: see `_only_from_site_source`.
    """
    if kind == "site":
        return _only_from_site_source(answer, source, posting_company)
    if not isinstance(answer, dict):
        return answer, 0
    kept = {k: v for k, v in answer.items() if k in ("summary", "skills") or source.get(k)}
    dropped = sum(1 for k in content_rules.RESUME if k in answer and k not in kept and k != "basics" and answer[k])
    dropped += _positions_and_degrees(kept, source, posting_company, "resume")
    return kept, dropped


def _same_when(one: object, other: object) -> bool:
    """Two dates are the same as far as both say it: "2015" and "2015-03" agree, "2015-03" and "2015-04" do not."""
    first, second = employers.parse_date(one), employers.parse_date(other)
    if first is None or second is None or first[0] != second[0]:
        return False
    return first[1] is None or second[1] is None or first[1] == second[1]


def _same_period(entry: dict, known: dict) -> bool:
    """It began, or it ended, when the source's entry says."""
    return _same_when(entry.get("start_date"), known.get("start_date")) or _same_when(
        entry.get("end_date"), known.get("end_date")
    )


def _has_period(entry: dict) -> bool:
    return any(employers.parse_date(entry.get(f)) is not None for f in ("start_date", "end_date"))


def _position_stands(entry: dict, known: dict, posting: str) -> bool:
    """Whether a position of a site's answer is the source's entry `known`, worded again or not.

    The same company, and the same title or the same start or end; the company alone when the
    source's entry has no title and no date. The title alone only when one of the two has no
    company. Never at the posting's company: the source must have it there, and so must `known`.
    """
    at, there = employers.normalise_company(entry.get("company")), employers.normalise_company(known.get("company"))
    title, theirs = employers.normalise_text(entry.get("title")), employers.normalise_text(known.get("title"))
    like_title = bool(title and theirs) and _alike(title, {theirs})
    if at and there:
        if not _alike(at, {there}):
            return False
        if at == posting and there != posting:
            return False
        return like_title or _same_period(entry, known) or (not theirs and not _has_period(known))
    return like_title and not (at and at == posting)


def _degree_stands(entry: dict, known: dict) -> bool:
    """Whether a degree of a site's answer is the source's entry `known`. The school alike, and the
    degree or the field alike or the same dates; the school alone when `known` has nothing else.
    The degree alone only when one of the two has no school."""
    school, there = employers.normalise_text(entry.get("institution")), employers.normalise_text(known.get("institution"))
    degrees = {
        employers.normalise_text(v)
        for v in (known.get("degree"), known.get("field"), f"{known.get('degree') or ''} {known.get('field') or ''}")
    } - {""}
    wrote = [employers.normalise_text(entry.get(f)) for f in ("degree", "field")]
    like = any(w and _alike(w, degrees) for w in wrote)
    if school and there:
        if not _alike(school, {there}):
            return False
        return like or _same_period(entry, known) or (not degrees and not _has_period(known))
    return like


def _entries_kept(entries: list[dict], known: list[dict], strict, loose) -> list[dict]:
    """The entries of a site's answer that are entries of the source.

    First the strict test, against any entry of the source, noting which source entries it matched.
    Then, for what is left, the loose test one to one against the source entries nobody matched: so a
    position reworded past the strict test finds its place, while an invented second position at a
    real employer finds none, since the one real position is taken.
    """
    taken: set[int] = set()
    kept: list[bool] = []
    for entry in entries:
        hit = next((j for j, k in enumerate(known) if strict(entry, k)), None)
        if hit is not None:
            taken.add(hit)
        kept.append(hit is not None)
    for i, entry in enumerate(entries):
        if kept[i]:
            continue
        hit = next((j for j, k in enumerate(known) if j not in taken and loose(entry, k)), None)
        if hit is not None:
            taken.add(hit)
            kept[i] = True
    return [e for e, ok in zip(entries, kept) if ok]


def _position_loosely(entry: dict, known: dict, posting: str) -> bool:
    """A position the strict test refused, against a source entry nobody matched: the same company
    (nothing else asked), or another name of it (IBM, International Business Machines) with the same
    title and the same start or end. Never at the posting's company unless the source has it there."""
    at, there = employers.normalise_company(entry.get("company")), employers.normalise_company(known.get("company"))
    if not at or not there or (at == posting and there != posting):
        return False
    if _alike(at, {there}):
        return True
    title, theirs = employers.normalise_text(entry.get("title")), employers.normalise_text(known.get("title"))
    return bool(title and theirs) and _alike(title, {theirs}) and _same_period(entry, known) and at != posting


def _degree_loosely(entry: dict, known: dict) -> bool:
    """A degree the strict test refused: the same school (nothing else asked), or another form of its
    name with the degree or the field alike and the same dates."""
    school, there = employers.normalise_text(entry.get("institution")), employers.normalise_text(known.get("institution"))
    if not school or not there:
        return False
    if _alike(school, {there}):
        return True
    degrees = {
        employers.normalise_text(v)
        for v in (known.get("degree"), known.get("field"), f"{known.get('degree') or ''} {known.get('field') or ''}")
    } - {""}
    wrote = [employers.normalise_text(entry.get(f)) for f in ("degree", "field")]
    return any(w and _alike(w, degrees) for w in wrote) and _same_period(entry, known)


def _site_positions_and_degrees(kept: dict, source: dict, posting_company: str | None) -> int:
    """Take from a site's answer the positions and degrees the source's entries do not stand behind. Returns how many."""
    dropped = 0
    posting = employers.normalise_company(posting_company)
    for section, strict, loose in (
        ("experience", lambda e, k: _position_stands(e, k, posting), lambda e, k: _position_loosely(e, k, posting)),
        ("education", _degree_stands, _degree_loosely),
    ):
        known = [e for e in source.get(section) or [] if isinstance(e, dict)]
        entries = content_rules.normalise("site", {section: kept.get(section)}).get(section)
        if not entries:
            continue  # nothing that can be read: `lost_sections` says so
        true = _entries_kept(entries, known, strict, loose)
        dropped += len(entries) - len(true)
        kept[section] = true
    return dropped


# The fields that name an entry of a site's other sections: one of them like the source's keeps it.
_SITE_NAMES = {
    "certifications": ("name", "issuer"),
    "projects": ("name",),
    "publications": ("title", "venue"),
    "awards": ("title", "issuer"),
    "volunteer": ("organization", "role"),
    "languages": ("language",),
}
_SITE_CONTACT = ("name", "email", "phone", "location", "linkedin", "website")


def _only_from_site_source(answer: object, source: dict, posting_company: str | None) -> tuple[object, int]:
    """A site's tailored answer held to the source, for a site made from chosen documents.

    A site is public the moment it is built, and the model writes its contact details itself
    (a resume's come from the profile by code), so more is held than for a resume: a section the
    source has nothing for goes (the skills and the basics stay); a position or degree stays only
    when an entry of the source is the same one (company and title or date, school and degree,
    field or date: `_position_stands`, `_degree_stands`); an entry of the other sections none of whose names is like one of the source's goes
    (one match is enough), and so does a language the source does not have. Name, email, phone,
    place, LinkedIn and website are the source's, and absent when it has none; the title and the
    summary are the model's, or the source's when it wrote none.
    """
    if not isinstance(answer, dict):
        return answer, 0
    kept = {k: v for k, v in answer.items() if k in ("basics", "skills") or source.get(k)}
    dropped = sum(1 for k in content_rules.SITE if k in answer and k not in kept and k != "basics" and answer[k])
    dropped += _site_positions_and_degrees(kept, source, posting_company)
    for section, fields in _SITE_NAMES.items():
        known = [e for e in source.get(section) or [] if isinstance(e, dict)]
        entries = content_rules.normalise("site", {section: kept.get(section)}).get(section)
        if not entries:
            continue
        names = {f: {employers.normalise_text(e.get(f)) for e in known} - {""} for f in fields}
        true = [e for e in entries if any(_alike(employers.normalise_text(e.get(f)), names[f]) for f in fields)]
        dropped += len(entries) - len(true)
        kept[section] = true
    wrote = content_rules.normalise("site", {"basics": kept.get("basics")}).get("basics") or {}
    own = source.get("basics") if isinstance(source.get("basics"), dict) else {}
    basics = {f: own[f] for f in _SITE_CONTACT if isinstance(own.get(f), str) and own[f].strip()}
    name = employers.normalise_text(basics.get("name"))
    for field in ("title", "summary"):
        value = wrote.get(field) or own.get(field)
        if field == "title" and name and employers.normalise_text(value) == name:
            # A small model wrote the person's name as their title: the source's title, if it has one.
            value = own.get(field) if employers.normalise_text(own.get(field)) != name else None
        if isinstance(value, str) and value.strip():
            basics[field] = value
    if basics:
        kept["basics"] = basics
    else:
        kept.pop("basics", None)
    return kept, dropped


def content_from_answer(answer: object, profile_data: object) -> dict:
    """What a resume stores, from what the model answered.

    The model's own `basics` is thrown away, the positions get the grouping of the profile,
    and the person's basics come from the profile. An answer with no usable text in it
    raises ValueError (an empty resume must not be published).
    """
    content = content_rules.normalise("resume", answer)
    content.pop("basics", None)
    if not content:
        raise NoUsableAnswer("The model's answer had no resume text in it.")
    return _complete(content, profile_data)


def stored_content(tailored_content: object, revision: int, profile_data: object) -> dict:
    """What the app opens. Never raises.

    Revision 0 is a row made before contents were kept: its basics were never stored (a
    `basics` in it is the model's and is thrown away), so the profile's are put in, with
    the profile's grouping. From revision 1 the row holds everything and the profile is
    not looked at.
    """
    content = content_rules.normalise("resume", tailored_content)
    if revision >= 1:
        return content
    content.pop("basics", None)
    return _complete(content, profile_data)


def _experience_groups(experience: object, profile_experience: object, marks: bool = False) -> list[dict]:
    """The resume's positions grouped by employer, for the template.

    `profile_experience` is the profile the content was made from: the model's entries get
    its grouping back (employers.with_groups_from), since the model never saw it. Each
    position carries `index`, its place in the content's own list (before anything that is
    not an entry is left out), for the marks of the editing view. Who carries a heading and who
    prints a name of its own is decided by `employers.layout`, as for a site's page. With `marks`
    it also says which positions were emptied of their company name (`empty_company`), and, for
    a company that has no name at all, which position carries the empty heading and which others
    share it.
    """
    if not isinstance(experience, list):
        return []
    entries = employers.with_groups_from(experience, profile_experience) if profile_experience else experience
    groups = []
    for one in employers.layout(entries, marks):
        positions = [
            {
                **entries[i],
                "index": i,
                "show_company": one["show"][i],
                # Emptied under a heading that has a name: its own empty place (view only).
                "empty_company": one["empty"][i],
            }
            for i in one["order"]
        ]
        groups.append(
            {
                "company": one["company"],
                "company_index": one["named"],
                "positions": positions,
                "shares": [f"experience.{i}.company" for i in one["shares"]],
                "indexes": one["indexes"],
                "empty_heading": one["empty_heading"],
                "empty_shares": [f"experience.{i}.company" for i in one["empty_shares"]],
            }
        )
    return groups


def _editor(marks: bool):
    """The function the templates write every value through.

    Without marks it hands the value back, so that autoescape does what it always did. With
    marks the text is escaped here and wrapped in a span that says which field of the
    content it is. An empty one is marked too: a bullet just added is empty, and the cursor
    has to find its place.
    """

    def edit(value, *path, shared=()):
        if not marks:
            return value
        name = ".".join(str(part) for part in path)
        value = "" if value is None else value
        if shared:
            # `shared`: the other places holding the same value (a heading over several positions).
            return Markup('<span data-edit="%s" data-with="%s">%s</span>') % (name, " ".join(shared), value)
        return Markup('<span data-edit="%s">%s</span>') % (name, value)

    return edit


def _view_tools(marks: bool, edit) -> dict:
    """What the templates use besides `edit`, all of them silent without marks.

    `has(value)`: without marks the plain truth value, so a template that asks it prints what it
    always did; with marks also true for a text that is there and empty or blank, so that an
    emptied field keeps its place. `item(*path)`, `company(indexes)` and `add(section)` write
    the attributes and places the editing view works on; they give nothing without marks.
    """

    def has(value) -> bool:
        if not marks:
            return bool(value)
        return isinstance(value, str) or (value is not None and not isinstance(value, Undefined) and bool(value))

    def none_of(*values) -> bool:
        """Marks only: nothing of these is there, so an entry would have no place for the cursor."""
        return marks and not any(has(value) for value in values)

    def item(*path) -> str:
        if not marks:
            return ""
        return Markup(' data-item="%s"') % ".".join(str(part) for part in path)

    def company(indexes) -> str:
        if not marks:
            return ""
        return Markup(' data-company="%s"') % " ".join(str(i) for i in indexes)

    def add(section: str) -> str:
        if not marks:
            return ""
        return Markup('\n    <div data-add="%s"></div>') % section

    def dates(entry: dict, section: str, index: int) -> str:
        """The two dates of a position as the template prints them, without the surrounding span.

        Marks aside this is `start – end`, with "Present" for a start and no end. With marks a
        start and an end that are both there and empty are two empty places, not "Present" (the
        PDF prints no dates for them either); one that is there and empty beside one that is
        missing stays one empty place, with nothing invented beside it.
        """
        start, end = entry.get("start_date"), entry.get("end_date")
        if marks and not start and not end:
            there = [(name, value) for name, value in (("start_date", start), ("end_date", end)) if has(value)]
            return Markup(" – ").join(edit(value, section, index, name) for name, value in there)
        parts = [edit(start or "", section, index, "start_date")]
        if start:
            parts.append(" – ")
        parts.append(edit(end or "Present", section, index, "end_date"))
        return Markup("").join(escape(part) for part in parts)

    return {"none_of": none_of, "has": has, "item": item, "company": company, "add": add, "dates": dates}


def render_resume_html(
    resume_content: dict,
    basics: dict,
    theme: str,
    profile_experience: list | None = None,
    marks: bool = False,
    view_head: str = "",
    view_css: str = "",
) -> str:
    """Render resume content to HTML using the specified theme template.

    Positions at one employer stand under its name; `profile_experience` (the profile's
    experience list) says which positions the person grouped by hand. employer_group is
    only read, never printed. With `marks` every printed value of the content is wrapped
    in `<span data-edit="experience.0.title">`; without, the output is as it always was.
    `view_head` and `view_css` are the editing view's own, see `render_resume_view`.
    """
    if theme not in VALID_THEMES:
        raise ValueError(f"Unknown theme: {theme}. Valid themes: {VALID_THEMES}")

    env = Environment(
        loader=FileSystemLoader(str(TEMPLATES_DIR)),
        autoescape=True,
    )
    template = env.get_template(f"{theme}.html.j2")

    # Read theme CSS
    css_path = TEMPLATES_DIR / f"{theme}.css"
    theme_css = css_path.read_text() if css_path.exists() else ""

    # Read base CSS
    base_css_path = TEMPLATES_DIR / "base.css"
    base_css = base_css_path.read_text() if base_css_path.exists() else ""

    groups = _experience_groups(resume_content.get("experience"), profile_experience, marks)

    # The styles of a company with several positions are added only when there is one.
    grouped_css = ""
    if any(len(g["positions"]) > 1 for g in groups):
        grouped_css = (TEMPLATES_DIR / "grouped.css").read_text()
        theme_grouped = TEMPLATES_DIR / f"{theme}.grouped.css"
        if theme_grouped.exists():
            grouped_css += theme_grouped.read_text()

    edit = _editor(marks)
    return template.render(
        basics=basics,
        content=resume_content,
        experience_groups=groups,
        base_css=base_css,
        theme_css=theme_css,
        grouped_css=grouped_css,
        edit=edit,
        **_view_tools(marks, edit),
        view_head=view_head,
        view_css=view_css,
    )


# The first element of the view's head. The admin app runs the view in a frame that is allowed
# scripts (so that it can work on the page from outside, which Safari needs); this is what keeps
# anything in the document from running.
VIEW_POLICY = (
    "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; "
    "font-src https://fonts.gstatic.com; img-src blob: data:; base-uri 'none'; form-action 'none'"
)
# A browser has no @page margins: the same ones are put around the body, white as on the PDF's
# sheet, so that a theme's tint and border stay with the text area. Narrower on a phone, where a
# long address also breaks instead of being cut off.
VIEW_CSS = (
    "html { box-sizing: border-box; max-width: 8.5in; margin: 0 auto; padding: 0.6in 0.7in; background: #fff; } "
    "body { overflow-wrap: anywhere; } "
    "@media (max-width: 600px) { html { padding: 0.3in; } }"
)


def render_resume_view(content: dict, theme: str) -> str:
    """The HTML the admin app shows: the resume with marks, its basics from the content itself."""
    basics = content.get("basics")
    return render_resume_html(
        content,
        basics if isinstance(basics, dict) else {},
        theme,
        marks=True,
        view_head=f'<meta http-equiv="Content-Security-Policy" content="{VIEW_POLICY}">',
        view_css=VIEW_CSS,
    )


def render_pdf(html: str) -> bytes:
    """Convert HTML to PDF bytes using WeasyPrint."""
    from weasyprint import HTML

    return HTML(string=html).write_pdf()


def count_pdf_pages(pdf_bytes: bytes) -> int:
    """Count pages in a PDF from bytes using pymupdf (already a project dependency)."""
    import fitz  # pymupdf

    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    count = len(doc)
    doc.close()
    return max(count, 1)
