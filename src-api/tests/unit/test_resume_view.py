"""The resume as the admin app shows it: marked, escaped, and the same as the PDF without marks.

Every value the template prints is written through one function; with marks it is wrapped in
`<span data-edit="experience.0.title">`. Invented people only.
"""
import json
import random
import re
from html.parser import HTMLParser
from pathlib import Path

import pytest

from app.services import content_rules, resume_generator
from app.services.resume_generator import (
    VALID_THEMES,
    VIEW_CSS,
    build_trim_prompt,
    content_from_answer,
    render_resume_html,
    render_resume_view,
    stored_content,
)
from tests.unit.test_resume_recorded import BASICS, CONTENT

RECORDED = Path(__file__).parent / "recorded_resumes"
SECTIONS = ("experience", "skills", "education", "certifications", "projects", "publications", "awards", "languages")


class _Head(HTMLParser):
    """The first element inside <head>."""

    def __init__(self):
        super().__init__()
        self.first_in_head: str | None = None
        self._in_head = False

    def handle_starttag(self, tag, attrs):
        if tag == "head":
            self._in_head = True
        elif self._in_head and self.first_in_head is None:
            self.first_in_head = tag


def marks_of(html: str) -> list[tuple[str, str]]:
    """Every `data-edit` span's path and text. A span never holds another mark."""
    found = []
    for match in re.finditer(r'<span data-edit="([^"]*)"(?: data-with="[^"]*")?>(.*?)</span>', html, re.DOTALL):
        assert "<" not in match.group(2), "a mark holds a tag"
        found.append((match.group(1), match.group(2)))
    return found


def unmarked(html: str) -> str:
    """The page without its marks: the spans, the attributes and the places to add go, nothing else."""
    html = re.sub(r'<span data-edit="[^"]*"(?: data-with="[^"]*")?>(.*?)</span>', r"\1", html, flags=re.DOTALL)
    html = re.sub(r' data-(?:item|company)="[^"]*"', "", html)
    return re.sub(r'\n    <div data-add="[^"]*"></div>', "", html)


def without_the_views_additions(html: str) -> str:
    html = re.sub(r'<meta http-equiv="Content-Security-Policy"[^>]*>', "", html, count=1)
    return html.replace(f"\n    <style>{VIEW_CSS}</style>", "", 1)


def walk(content: dict, path: str):
    """The value at 'experience.0.bullets.1' in the content; None when it is not there."""
    value: object = content
    for part in path.split("."):
        if isinstance(value, dict):
            value = value.get(part)
        elif isinstance(value, list) and part.isdigit() and int(part) < len(value):
            value = value[int(part)]
        else:
            return None
    return value


def unescape(text: str) -> str:
    import html as html_lib

    return html_lib.unescape(text)


FULL = {
    "basics": {**BASICS},
    "summary": "Builds dependable internal platforms.",
    "experience": [
        {"company": "Northwind Works", "title": "Lead Engineer", "start_date": "2021-03", "bullets": ["Led the move.", "Cut deploys."]},
        {"company": "Harbor Light Labs", "title": "Software Engineer", "start_date": "2017-06", "end_date": "2021-02", "bullets": ["Built billing."]},
        {"title": "Consultant", "start_date": "2015", "end_date": "2016"},
        {"company": "Only Company"},
    ],
    "skills": [{"category": "Languages", "items": ["Python", "Go"]}, {"items": ["Make"]}],
    "education": [{"institution": "Lakeside University", "degree": "BSc", "end_date": "2015"}, {"institution": "Only Uni"}],
    "certifications": [{"name": "Cloud Practitioner", "issuer": "Example Cloud", "date": "2020"}],
    "projects": [{"name": "Tidepool", "description": "A small queue.", "technologies": ["Go", "SQL"]}],
    "publications": [{"title": "Small queues", "venue": "Example Journal", "date": "2019"}],
    "awards": [{"title": "Engineering Award", "issuer": "Northwind Works", "date": "2022"}],
    "languages": [{"language": "English", "proficiency": "Native"}],
}

# Positions at one company, stored in an order that is not the order shown, one of them under
# its own (really different) name, a non-entry before them, and a group set by hand.
GROUPED = {
    "basics": {"name": "Jordan Example"},
    "experience": [
        None,
        {"company": "Acme", "title": "Early", "start_date": "2010", "end_date": "2012", "bullets": ["a"]},
        {"company": "Acme", "title": "Current", "start_date": "2019", "bullets": ["b", "c"]},
        {"company": "Acme Inc.", "title": "Middle", "start_date": "2013", "end_date": "2018"},
        {"company": "Acme Labs", "title": "Merged by hand", "start_date": "2012", "end_date": "2013", "employer_group": "g"},
        {"company": "Acme", "title": "Grouped too", "start_date": "2008", "end_date": "2009", "employer_group": "g"},
        "not an entry",
        {"company": "Beta", "title": "Elsewhere", "start_date": "2000", "end_date": "2001"},
    ],
}


# --- the same as without marks ---------------------------------------------------------------


@pytest.mark.parametrize("theme", VALID_THEMES)
def test_marks_stripped_give_exactly_the_recorded_page(theme):
    marked = render_resume_html(CONTENT, BASICS, theme, marks=True)
    assert marked != (RECORDED / f"{theme}.html").read_text()
    assert unmarked(marked) == (RECORDED / f"{theme}.html").read_text()


@pytest.mark.parametrize("theme", VALID_THEMES)
@pytest.mark.parametrize("content", [FULL, GROUPED], ids=["full", "grouped"])
def test_without_marks_nothing_changes_and_stripping_the_marks_gives_that_page(theme, content):
    plain = render_resume_html(content, content["basics"], theme)
    assert "data-edit" not in plain
    assert unmarked(render_resume_html(content, content["basics"], theme, marks=True)) == plain
    assert without_the_views_additions(unmarked(render_resume_view(content, theme))) == plain


@pytest.mark.parametrize("theme", VALID_THEMES)
def test_the_view_has_the_policy_first_in_the_head_and_its_own_style_last(theme):
    html = render_resume_view(FULL, theme)
    parser = _Head()
    parser.feed(html)
    assert parser.first_in_head == "meta"
    head = html[html.index("<head>") : html.index("</head>")]
    assert head.startswith('<head><meta http-equiv="Content-Security-Policy" content="default-src \'none\';')
    assert "base-uri 'none'; form-action 'none'" in head
    assert "script-src" not in head and "'unsafe-eval'" not in head
    assert head.rstrip().endswith(f"<style>{VIEW_CSS}</style>")
    assert "0.6in 0.7in" in VIEW_CSS and "max-width: 8.5in" in VIEW_CSS
    # the page itself carries no script and no other policy
    assert "<script" not in html.lower()
    assert html.count("Content-Security-Policy") == 1


# --- every mark leads to what is printed in it -------------------------------------------------


def check_marks(content: dict, theme: str) -> list[tuple[str, str]]:
    marks = marks_of(render_resume_view(content, theme))
    assert marks
    for path, text in marks:
        value = walk(content, path)
        printed = unescape(text)
        if value is None or value == "":
            # Nothing is printed for an empty value but the two stand-ins a missing name and a missing end have.
            assert (
                printed == ""
                or (path.endswith("basics.name") and value is None and printed == "Name")
                or (path.endswith(".end_date") and printed == "Present")
            ), (path, printed)
        elif path.startswith("experience.") and path.endswith(".company") and isinstance(value, str):
            assert printed == value.strip(), path  # a company's heading is printed trimmed
        else:
            assert printed == value, (path, printed, value)
    return marks


@pytest.mark.parametrize("theme", VALID_THEMES)
def test_every_mark_leads_to_the_value_printed_in_it(theme):
    check_marks(FULL, theme)
    check_marks(GROUPED, theme)


def test_every_known_field_with_something_in_it_has_a_mark():
    marks = {path for path, _ in check_marks(FULL, "plain")}
    leaves = set()
    for name, section in content_rules.RESUME.items():
        value = FULL.get(name)
        if section.kind == "text":
            leaves.add(name)
        elif section.kind == "dict":
            leaves |= {f"{name}.{field}" for field, text in value.items() if text}
        else:
            for i, entry in enumerate(value):
                for field, kind in section.fields.items():
                    if field not in entry:
                        continue
                    if kind == "list":
                        leaves |= {f"{name}.{i}.{field}.{j}" for j in range(len(entry[field]))}
                    elif kind == "text":
                        leaves.add(f"{name}.{i}.{field}")
    assert leaves - marks == set()
    assert not any("employer_group" in path for path in marks)


def test_paths_use_the_contents_own_names_and_places_not_the_order_shown():
    marks = dict(check_marks(GROUPED, "plain"))
    # the entry before it is not an entry, and it still counts: the first position is at 1
    assert marks["experience.2.title"] == "Current"
    assert marks["experience.1.title"] == "Early"
    assert marks["experience.7.title"] == "Elsewhere"
    assert [p for p in marks if p.startswith("experience.0") or p.startswith("experience.6")] == []
    # printed in the order shown: Acme's three (newest first), the hand-made group's two, then Beta
    shown = [p for p, _ in marks_of(render_resume_view(GROUPED, "plain")) if p.endswith(".title")]
    assert shown == ["experience.2.title", "experience.3.title", "experience.1.title", "experience.4.title", "experience.5.title", "experience.7.title"]


def test_a_companys_heading_is_marked_with_the_position_whose_name_it_is():
    content = {
        "experience": [
            {"company": "Acme", "title": "Early", "start_date": "2010", "end_date": "2012"},
            {"title": "No name", "start_date": "2020", "employer_group": "g"},
            {"company": "Acme", "title": "Late", "start_date": "2013", "end_date": "2016", "employer_group": "g"},
        ]
    }
    html = render_resume_view(content, "plain")
    # the heading's name is on the first position shown that has one: index 2 (index 1 has none)
    assert '<div class="employer-name"><span data-edit="experience.2.company">Acme</span></div>' in html
    check_marks({"basics": {"name": "N"}, **content}, "plain")


def test_a_position_under_its_own_company_name_is_marked_where_it_is_printed():
    html = render_resume_view(GROUPED, "plain")
    assert '<span class="entry-subtitle"><span data-edit="experience.3.company">Acme Inc.</span></span>' not in html  # same company: not repeated
    assert 'data-edit="experience.4.company">Acme Labs</span>' in html  # a different name, merged by hand: says its own
    assert html.count("employer-name") >= 1


def test_a_fallback_is_marked_as_the_field_really_printed():
    content = {
        "experience": [{"company": "Only Company"}, {"title": "Only Title", "start_date": "2020"}],
        "education": [{"institution": "Only Uni"}, {"degree": "Only Degree"}],
    }
    marks = dict(check_marks({"basics": {}, **content}, "plain"))
    assert marks["experience.0.company"] == "Only Company"
    assert marks["experience.1.title"] == "Only Title"
    assert marks["education.0.institution"] == "Only Uni"
    assert marks["education.1.degree"] == "Only Degree"
    assert marks["basics.name"] == "Name"  # an empty name still shows where to type it
    assert marks["experience.1.end_date"] == "Present"


def test_dates_are_two_marks_and_the_dash_is_outside_them():
    html = render_resume_view({"experience": [{"company": "A", "title": "T", "start_date": "2019", "end_date": "2020"}]}, "plain")
    assert '<span data-edit="experience.0.start_date">2019</span> – <span data-edit="experience.0.end_date">2020</span>' in html


def test_skills_and_technologies_are_one_mark_each_with_the_same_commas():
    html = render_resume_view(FULL, "plain")
    assert '<span data-edit="skills.0.items.0">Python</span>, <span data-edit="skills.0.items.1">Go</span>' in html
    assert '<span data-edit="projects.0.technologies.0">Go</span>, <span data-edit="projects.0.technologies.1">SQL</span>' in html
    assert "Python, Go" in render_resume_html(FULL, FULL["basics"], "plain")
    # section titles, colons and the dash stay outside
    assert '<span class="label"><span data-edit="skills.0.category">Languages</span>:</span>' in html
    assert '<div class="section-title">Skills</div>' in html


# --- nothing typed runs ------------------------------------------------------------------------

HOSTILE = [
    "<script>alert(1)</script>",
    "<img src=x onerror=alert(1)>",
    "</style><b>x",
    'a "double" quote and \'single\'',
    "{{ 7*7 }}",
    "{% if 1 %}x{% endif %}",
]


def hostile_content(payload: str) -> dict:
    content: dict = {}
    for name, section in content_rules.RESUME.items():
        if section.kind == "text":
            content[name] = payload
            continue

        def entry():
            return {f: ([payload, payload] if kind == "list" else payload) for f, kind in section.fields.items() if kind != "group"}

        content[name] = entry() if section.kind == "dict" else [entry(), entry()]
    return content


@pytest.mark.parametrize("theme", VALID_THEMES)
@pytest.mark.parametrize("payload", HOSTILE)
def test_what_is_typed_in_every_field_comes_back_escaped_with_and_without_marks(theme, payload):
    content = hostile_content(payload)
    for html in (
        render_resume_html(content, content["basics"], theme),
        render_resume_html(content, content["basics"], theme, marks=True),
        render_resume_view(content, theme),
    ):
        body = html[html.index("<body") :]
        assert "<script" not in html.lower()
        assert "<img" not in html and "<b>x" not in body
        assert html.count("<style>") == html.count("</style>")
        assert (payload in body) == payload.startswith("{")  # a template's syntax is only text; the rest is escaped
        assert unescape(body).count(payload) > 10  # printed as text, all of them
        assert "49" not in body
    for path, _ in marks_of(render_resume_view(content, theme)):
        assert re.fullmatch(r"[a-z_]+(\.\d+)?(\.[a-z_]+)?(\.\d+)?", path), path


def test_no_style_is_closed_early_by_what_is_typed():
    content = hostile_content("</style><script>alert(1)</script>")
    html = render_resume_view(content, "plain")
    assert html.count("<style>") == html.count("</style>")
    assert "<script" not in html


# --- what the model answered -------------------------------------------------------------------

PROFILE = {
    "basics": {"name": "Wren Halloway", "title": "Engineer", "email": "wren@example.com", "photo": "https://example.com/p.png"},
    "experience": [
        {"company": "Acme", "title": "Lead", "start_date": "2020", "employer_group": "mine"},
        {"company": "Beta Labs", "title": "Engineer", "start_date": "2015", "end_date": "2020", "employer_group": "mine"},
    ],
}


def test_an_answer_with_a_number_for_a_date_a_text_for_a_list_its_own_basics_and_group():
    answer = {
        "basics": {"name": "Somebody Else", "email": "other@example.com"},
        "summary": "A summary.",
        "experience": [
            {"company": "Acme", "title": "Lead", "start_date": 2020, "bullets": "Led a team.", "employer_group": "made-up"},
            {"company": "Beta Labs", "title": "Engineer", "start_date": "2015", "end_date": 2020.0, "bullets": ["Built."]},
        ],
        "certifications": [{"name": "Cert", "date": 2019}],
        "skills": ["Python", "Go"],
    }
    content = content_from_answer(answer, PROFILE)
    assert content["basics"] == {"name": "Wren Halloway", "title": "Engineer", "email": "wren@example.com"}
    assert list(content)[0] == "basics"
    lead, engineer = content["experience"]
    assert lead["start_date"] == "2020" and lead["bullets"] == ["Led a team."]
    assert engineer["end_date"] == "2020"
    # the profile's grouping, not the model's: the two are one employer, by the profile's hand
    assert lead["employer_group"] == engineer["employer_group"] != "made-up"
    assert content["certifications"] == [{"name": "Cert", "date": "2019"}]
    assert content["skills"] == [{"items": ["Python", "Go"]}]
    assert "Somebody" not in json.dumps(content)
    assert content_rules.shape("resume", content) == content


def test_a_group_the_model_made_up_goes_also_when_the_profile_has_no_positions():
    answer = {"experience": [{"company": "Acme", "title": "Lead", "employer_group": "made-up"}]}
    for profile in ({"basics": {"name": "A"}}, {"basics": {"name": "A"}, "experience": []}, {"experience": "text"}, None):
        content = content_from_answer(answer, profile)
        assert "employer_group" not in content["experience"][0]


def test_an_answer_with_nothing_usable_raises_without_the_persons_text():
    for answer in (None, "text", [], 5, {}, {"basics": {"name": "X"}}, {"experience": [], "summary": " "}, {"experience": [{"junk": 1}]}):
        with pytest.raises(ValueError) as caught:
            content_from_answer(answer, PROFILE)
        assert "Wren" not in str(caught.value) and "example.com" not in str(caught.value)


def test_stored_content_of_an_older_row_is_completed_and_of_a_newer_one_is_not():
    old = {"basics": {"name": "The Model's"}, "summary": "S", "experience": [{"company": "Acme", "title": "Lead", "start_date": 2020, "bullets": "x"}]}
    opened = stored_content(old, 0, PROFILE)
    assert opened["basics"]["name"] == "Wren Halloway"
    assert opened["experience"][0]["employer_group"] == "original-0"
    assert opened["experience"][0]["start_date"] == "2020"
    assert old["basics"]["name"] == "The Model's"  # what was stored is left alone

    own = {"basics": {"name": "Edited Name"}, "experience": [{"company": "Acme", "start_date": 2020, "employer_group": "kept"}]}
    kept = stored_content(own, 1, {"basics": {"name": "Profile Name"}})
    assert kept == {"basics": {"name": "Edited Name"}, "experience": [{"company": "Acme", "start_date": "2020", "employer_group": "kept"}]}


def test_stored_content_never_raises():
    for stored in (None, "x", 5, [], {"experience": 5}, {"summary": {"a": 1}}):
        for revision in (0, 1, 7):
            for profile in (None, {}, {"basics": 5, "experience": {"a": 1}}, PROFILE):
                assert isinstance(stored_content(stored, revision, profile), dict)


def test_the_trim_prompt_holds_neither_the_name_nor_the_email_nor_a_group():
    content = content_from_answer(
        {"summary": "A summary.", "experience": [{"company": "Acme", "title": "Lead", "bullets": ["x"]}]}, PROFILE
    )
    assert content["basics"] and content["experience"][0]["employer_group"]
    prompt = json.dumps(build_trim_prompt(content, 3, 2))
    for secret in ("Wren", "Halloway", "wren@example.com", "employer_group", "original-", "basics"):
        assert secret not in prompt
    assert "A summary." in prompt
    assert content["basics"]  # the content itself was not changed


def test_an_empty_value_of_a_draft_is_marked_so_that_the_cursor_finds_it():
    draft = {
        "experience": [{"title": "Engineer", "bullets": ["One", ""]}],
        "skills": [{"items": ["Go", ""]}],
        "certifications": [{}],
    }
    html = render_resume_view(draft, "plain")
    for path in ("experience.0.bullets.1", "skills.0.items.1", "certifications.0.name"):
        assert f'<span data-edit="{path}"></span>' in html, path
    assert ">None<" not in html


def test_the_view_leaves_the_themes_colour_border_and_padding_on_the_body():
    # The sheet's margins go around the body, as the PDF's do.
    body = re.search(r"body \{([^}]*)\}", resume_generator.VIEW_CSS).group(1)
    assert not re.search("background|padding|border|margin", body)


GROUPS_WITHOUT_ITEMS = [
    {"category": "Leadership", "items": []},
    {"category": "Leadership", "items": [None]},
    {"category": "Leadership", "items": [""]},
    {"category": "Leadership"},
    {"category": "Leadership", "items": None},
]


@pytest.mark.parametrize("group", GROUPS_WITHOUT_ITEMS)
def test_a_skill_group_without_items_is_printed_and_never_breaks_the_page(group):
    content = {"basics": {"name": "Jordan Example"}, "skills": [group, {"category": "Tools", "items": ["Git"]}]}
    drafts = [content_rules.normalise("resume", content), content_rules.shape("resume", content)]
    drafts.append(content_rules.check("resume", content))
    drafts.append(stored_content(content, 0, {"basics": {"name": "Jordan Example"}}))
    for draft in drafts:
        for html in (render_resume_view(draft, "plain"), render_resume_html(draft, draft["basics"], "plain")):
            assert "Leadership" in html and "Git" in html
            assert "method" not in html


def test_whatever_a_model_answers_can_be_rendered_after_it_is_brought_into_shape():
    rng = random.Random(14)
    fields = ["category", "items", "name", "title", "company", "bullets", "date", "end_date", "technologies", "issuer"]
    odd = [None, "", " ", "Text", 2019, 3.5, True, [], [None], [""], ["a", 1], {}, {"name": "Python"}, [{"text": "Led"}], {"a": ["b"]}]
    sections = [s for s in content_rules.RESUME if s != "basics"]
    for _ in range(400):
        answer = {
            s: rng.choice([rng.choice(odd), [{f: rng.choice(odd) for f in rng.sample(fields, 4)} for _ in range(2)]])
            for s in rng.sample(sections, 4)
        }
        draft = content_rules.normalise("resume", answer)
        render_resume_view(draft, "plain")
        render_resume_html(draft, {}, "plain")


# --- places in the view: empty texts, entries, companies, sections to add --------------------------

BASICS_FIELDS = ("name", "title", "email", "phone", "location", "linkedin", "website")
# Each section's texts and lists as the page prints them (the group is never printed).
TEXTS = {
    "experience": ("title", "company", "start_date", "end_date"),
    "skills": ("category",),
    "education": ("degree", "institution", "end_date"),
    "certifications": ("name", "issuer", "date"),
    "projects": ("name", "description"),
    "publications": ("title", "venue", "date"),
    "awards": ("title", "issuer", "date"),
    "languages": ("language", "proficiency"),
}
LISTS = {"experience": "bullets", "skills": "items", "projects": "technologies"}


def new_entry(section: str) -> dict:
    """What the app adds: every text there and empty, every list one empty line."""
    entry: dict = {name: "" for name in TEXTS[section]}
    if section in LISTS:
        entry[LISTS[section]] = [""]
    return entry


def paths_of(html: str) -> list[str]:
    return [path for path, _ in marks_of(html)]


def attrs(html: str, name: str) -> list[str]:
    return re.findall(rf' data-{name}="([^"]*)"', html)


def body_of(html: str) -> str:
    return html[html.index("<body>") :]


@pytest.mark.parametrize("theme", VALID_THEMES)
def test_a_text_that_is_there_and_empty_has_an_empty_place_and_a_missing_one_has_none(theme):
    for field in BASICS_FIELDS:
        there = render_resume_view({"basics": {"name": "Jordan Example", field: ""}}, theme)
        missing = render_resume_view({"basics": {"name": "Jordan Example"}}, theme)
        if field == "name":
            there = render_resume_view({"basics": {"name": ""}}, theme)
            assert paths_of(there).count("basics.name") == 1 and "Name" not in body_of(there)
            continue
        assert f'<span data-edit="basics.{field}"></span>' in there, field
        assert f"basics.{field}" not in paths_of(missing), field
    assert '<span data-edit="summary"></span>' in render_resume_view({"summary": ""}, theme)
    assert "summary" not in paths_of(render_resume_view({}, theme))
    for section, fields in TEXTS.items():
        for field in fields:
            others = {name: "x" for name in fields if name != field}
            if section == "experience":
                others["company"] = "Acme"  # a company's name is only printed alone when it is the one text
            for value, wanted in (("", True), (None, False)):
                entry = dict(others)
                if value is not None:
                    entry[field] = value
                html = render_resume_view({section: [entry]}, theme)
                path = f"{section}.0.{field}"
                present = path in paths_of(html)
                if wanted:
                    assert present, (section, field)
                    assert paths_of(html).count(path) == 1, (section, field)
                    if (section, field) != ("experience", "end_date"):  # a start and an end "" is "Present", as before
                        assert f'<span data-edit="{path}"></span>' in html, (section, field)
                elif field not in (fields[0], "title", "company", "degree", "institution", "name") and not (
                    section == "experience" and field.endswith("_date")
                ):
                    # A first text is always there to put the cursor in; the others print nothing
                    # (a position's dates keep what they did: a start beside an end, "Present").
                    assert not present, (section, field)


@pytest.mark.parametrize("theme", VALID_THEMES)
@pytest.mark.parametrize("section", list(TEXTS))
def test_a_new_entry_has_exactly_one_place_for_each_field(theme, section):
    for entries in ([new_entry(section)], [new_entry(section), new_entry(section)]):
        html = render_resume_view({"basics": {"name": "Jordan Example"}, section: entries}, theme)
        wanted = []
        for index in range(len(entries)):
            for field in TEXTS[section]:
                wanted.append(f"{section}.{index}.{field}")
            if section in LISTS:
                wanted.append(f"{section}.{index}.{LISTS[section]}.0")
        found = [p for p in paths_of(html) if p != "basics.name"]
        assert sorted(found) == sorted(wanted), section
        assert all(text == "" for path, text in marks_of(html) if path != "basics.name")
        assert attrs(html, "item")[0] == section
        assert attrs(html, "item")[1:] == [f"{section}.{i}" for i in range(len(entries))]


@pytest.mark.parametrize("theme", VALID_THEMES)
def test_a_fallback_never_writes_one_fields_text_under_anothers_mark(theme):
    cases = [
        ("experience", "title", "company", {"title": "Engineer", "company": ""}),
        ("experience", "title", "company", {"title": "", "company": "Acme"}),
        ("experience", "title", "company", {"company": "Acme"}),
        ("experience", "title", "company", {"title": "Engineer"}),
        ("experience", "title", "company", {"title": "", "company": ""}),
        ("education", "degree", "institution", {"degree": "BSc", "institution": ""}),
        ("education", "degree", "institution", {"degree": "", "institution": "Lakeside"}),
        ("education", "degree", "institution", {"institution": "Lakeside"}),
        ("education", "degree", "institution", {"degree": "", "institution": ""}),
    ]
    for section, first, second, entry in cases:
        html = render_resume_view({section: [entry]}, theme)
        shown = dict(marks_of(html))
        for field in (first, second):
            path = f"{section}.0.{field}"
            if path in shown:
                assert shown[path] == entry.get(field, ""), (entry, field)
        for field in (first, second):
            assert paths_of(html).count(f"{section}.0.{field}") <= 1
        if first in entry and second in entry:
            assert f"{section}.0.{first}" in shown and f"{section}.0.{second}" in shown
            assert " — " in html
        else:
            assert " — " not in body_of(html).split("Experience" if section == "experience" else "Education")[1]


@pytest.mark.parametrize("theme", VALID_THEMES)
def test_dates_both_there_and_empty_are_two_empty_places_not_present(theme):
    html = render_resume_view({"experience": [{"title": "T", "start_date": "", "end_date": ""}]}, theme)
    assert '<span class="entry-date"><span data-edit="experience.0.start_date"></span> – <span data-edit="experience.0.end_date"></span></span>' in html
    assert "Present" not in html
    # As before: a start and no end is "Present"; one there and empty beside a missing one is one empty place.
    html = render_resume_view({"experience": [{"title": "T", "start_date": "2019"}]}, theme)
    assert '<span data-edit="experience.0.start_date">2019</span> – <span data-edit="experience.0.end_date">Present</span>' in html
    html = render_resume_view({"experience": [{"title": "T", "start_date": ""}]}, theme)
    assert '<span class="entry-date"><span data-edit="experience.0.start_date"></span></span>' in html
    html = render_resume_view({"experience": [{"title": "T", "end_date": ""}]}, theme)
    assert '<span class="entry-date"><span data-edit="experience.0.end_date"></span></span>' in html
    html = render_resume_view({"experience": [{"title": "T"}]}, theme)
    assert "entry-date" not in html.split("<body>")[1]


def test_the_same_dates_print_no_dates_in_the_pdf():
    draft = {"experience": [{"title": "T", "start_date": "", "end_date": ""}]}
    assert "entry-date" not in body_of(render_resume_html(draft, {}, "plain"))


@pytest.mark.parametrize("theme", VALID_THEMES)
def test_a_section_with_nothing_in_it_has_a_place_to_add_and_basics_none(theme):
    html = render_resume_view({"basics": {"name": "Jordan Example"}}, theme)
    assert attrs(html, "add") == [s for s in ("summary", *SECTIONS)]
    assert attrs(html, "item") == []
    for empty in ({"awards": []}, {"awards": None}):
        html = render_resume_view({"basics": {"name": "Jordan Example"}, **empty}, theme)
        assert "awards" in attrs(html, "add")
    # In its place: between the sections around it.
    html = render_resume_view({"experience": [new_entry("experience")], "languages": [new_entry("languages")]}, theme)
    order = re.findall(r'data-(?:add|item)="([a-z]+)"(?= |>)', html)
    sections = [x for x in order if x in ("summary", *SECTIONS)]
    assert sections == ["summary", "experience", "skills", "education", "certifications", "projects", "publications", "awards", "languages"]
    assert "basics" not in attrs(html, "add")
    # One entry with only empty texts is printed, not offered.
    html = render_resume_view({"awards": [{}]}, theme)
    assert "awards" not in attrs(html, "add") and 'data-item="awards.0"' in html
    # An empty summary is there; a missing one is offered.
    html = render_resume_view({"summary": ""}, theme)
    assert "summary" not in attrs(html, "add") and 'data-item="summary"' in html


@pytest.mark.parametrize("theme", VALID_THEMES)
def test_the_new_attributes_and_places_never_appear_without_marks(theme):
    for content in (FULL, GROUPED, {"basics": {"name": "A"}}, {"awards": [new_entry("awards")], "experience": [new_entry("experience")]}):
        html = render_resume_html(content, content.get("basics", {}), theme)
        for word in ("data-item", "data-add", "data-company", "data-edit", "data-with"):
            assert word not in html


@pytest.mark.parametrize("theme", VALID_THEMES)
def test_data_company_lists_each_companys_positions_ascending_and_every_entry_once(theme):
    content = {
        "basics": {"name": "Jordan Example"},
        "experience": [
            {"company": "Acme", "title": "A1", "start_date": "2010", "end_date": "2011"},
            {"company": "Beta", "title": "B1", "start_date": "2012", "end_date": "2013"},
            None,
            {"company": "Acme", "title": "A2", "start_date": "2014", "end_date": "2015"},
            {"company": "Beta", "title": "B2", "start_date": "2016"},
            "not an entry",
            {"company": "Acme", "title": "A3", "start_date": "2018"},
            {"company": "Solo", "title": "S"},
        ],
    }
    html = render_resume_view(content, theme)
    companies = attrs(html, "company")
    assert sorted(companies) == ["0 3 6", "1 4", "7"]
    flat = [int(i) for group in companies for i in group.split()]
    assert sorted(flat) == [0, 1, 3, 4, 6, 7]
    for group in companies:  # ascending inside
        numbers = [int(i) for i in group.split()]
        assert numbers == sorted(numbers)
    # In the order shown: Acme, Beta, then Solo, as their first positions stand in the list.
    assert companies == ["0 3 6", "1 4", "7"]
    # The employer element carries it for several positions, the entry for one.
    assert re.search(r'<div class="employer" data-company="0 3 6">', html)
    assert re.search(r'<div class="entry" data-item="experience.7" data-company="7">', html)
    assert attrs(html, "item").count("experience.0") == 1


@pytest.mark.parametrize("theme", VALID_THEMES)
def test_new_positions_get_a_place_for_each_field_alone_and_beside_others(theme):
    fresh = {"company": "", "title": "", "start_date": "", "end_date": "", "bullets": [""]}
    # Alone, and several that are not grouped: each stands alone.
    html = render_resume_view({"experience": [fresh, dict(fresh)]}, theme)
    assert attrs(html, "company") == ["0", "1"]
    for i in (0, 1):
        for field in ("company", "title", "start_date", "end_date", "bullets.0"):
            assert paths_of(html).count(f"experience.{i}.{field}") == 1, (i, field)
    # At a company by its group.
    others = [{"company": "Acme", "title": "Lead", "start_date": "2019", "employer_group": "g"}]
    html = render_resume_view({"experience": [*others, {**fresh, "employer_group": "g"}]}, theme)
    assert attrs(html, "company") == ["0 1"]
    for field in ("title", "start_date", "end_date", "bullets.0"):
        assert paths_of(html).count(f"experience.1.{field}") == 1, field
    assert paths_of(html).count("experience.1.company") == 1  # its own place: it was emptied under a name
    assert paths_of(html).count("experience.0.company") == 1  # the heading
    # At a company by its name.
    html = render_resume_view({"experience": [{"company": "Acme", "title": "Lead", "start_date": "2019"}, {**fresh, "company": "Acme"}]}, theme)
    assert attrs(html, "company") == ["0 1"]
    for field in ("title", "start_date", "end_date", "bullets.0"):
        assert paths_of(html).count(f"experience.1.{field}") == 1, field
    # Its company is the heading's name: typing in the heading writes it too, so it has no mark of its own.
    assert paths_of(html).count("experience.0.company") == 1 and "experience.1.company" not in paths_of(html)
    assert 'data-with="experience.1.company"' in html


@pytest.mark.parametrize("theme", VALID_THEMES)
def test_a_heading_nobody_names_is_an_empty_place_for_the_first_emptied_position(theme):
    one = {"company": "", "title": "", "employer_group": "g", "start_date": "2019"}
    two = {"company": "", "title": "", "employer_group": "g", "start_date": "2015", "end_date": "2018"}
    three = {"title": "Third", "employer_group": "g", "start_date": "2010", "end_date": "2012"}  # no company at all
    html = render_resume_view({"experience": [two, three, one]}, theme)
    # In the order shown: one (current), two, three. The heading is for `one`, which is index 2, and shares index 0.
    assert '<div class="employer-name"><span data-edit="experience.2.company" data-with="experience.0.company"></span></div>' in html
    # No second mark for those under it, and none at all for the one with no company.
    assert paths_of(html).count("experience.2.company") == 1
    assert "experience.0.company" not in paths_of(html)  # only through the heading's data-with
    assert "experience.1.company" not in paths_of(html)
    # A heading that has a name: the emptied one gets its own place.
    named = {"company": "Acme", "title": "Head", "employer_group": "g", "start_date": "2020"}
    html = render_resume_view({"experience": [named, one, three]}, theme)
    assert '<div class="employer-name"><span data-edit="experience.0.company">Acme</span></div>' in html
    assert paths_of(html).count("experience.1.company") == 1
    assert "experience.2.company" not in paths_of(html)
    # Without marks the nameless heading prints nothing.
    plain = render_resume_html({"experience": [two, three, one]}, {}, theme)
    assert "employer-name" not in body_of(plain)


@pytest.mark.parametrize("theme", VALID_THEMES)
def test_every_line_has_its_mark_also_when_it_is_the_only_one_and_empty(theme):
    draft = {
        "experience": [{"title": "T", "bullets": [""]}],
        "skills": [{"category": "C", "items": [""]}],
        "projects": [{"name": "P", "technologies": [""]}],
    }
    html = render_resume_view(draft, theme)
    for path in ("experience.0.bullets.0", "skills.0.items.0", "projects.0.technologies.0"):
        assert f'<span data-edit="{path}"></span>' in html, path
    two = {"experience": [{"title": "T", "bullets": ["", ""]}], "skills": [{"items": ["", ""]}], "projects": [{"name": "P", "technologies": ["", ""]}]}
    paths = paths_of(render_resume_view(two, theme))
    for path in ("experience.0.bullets.1", "skills.0.items.1", "projects.0.technologies.1"):
        assert path in paths


@pytest.mark.parametrize("theme", VALID_THEMES)
def test_markup_in_a_neighbour_of_an_empty_field_stays_escaped(theme):
    payload = '<img src=x onerror="alert(1)"><b>'
    draft = {
        "basics": {"name": payload, "title": ""},
        "experience": [{"title": payload, "company": "", "start_date": payload, "end_date": ""}],
        "education": [{"degree": "", "institution": payload}],
        "awards": [{"title": "", "issuer": payload, "date": ""}],
    }
    html = render_resume_view(draft, theme)
    assert "<img" not in html and "<b>" not in html
    assert html.count("&lt;img") >= 4
    check_marks(draft, theme)


EMPTY_DRAFTS = {
    "empty": {
        "basics": {"name": "", "title": "", "email": "", "phone": "", "location": "", "linkedin": "", "website": ""},
        "summary": "",
        "experience": [
            {"company": "", "title": "", "start_date": "", "end_date": "", "bullets": [""]},
            {"company": "Acme", "title": "", "start_date": "", "end_date": "", "bullets": [""], "employer_group": "g"},
            {"company": "", "title": "", "start_date": "", "end_date": "", "bullets": [""], "employer_group": "g"},
        ],
        "skills": [{"category": "", "items": [""]}],
        "education": [{"institution": "", "degree": "", "end_date": ""}],
        "certifications": [{"name": "", "issuer": "", "date": ""}],
        "projects": [{"name": "", "description": "", "technologies": [""]}],
        "publications": [{"title": "", "venue": "", "date": ""}],
        "awards": [{"title": "", "issuer": "", "date": ""}],
        "languages": [{"language": "", "proficiency": ""}],
    },
    "sparse": {
        "basics": {"name": "Jordan Example"},
        "experience": [{"company": "Acme"}, {"title": "T", "start_date": "2019"}, {}],
        "education": [{}, {"institution": "U"}],
        "awards": [{}],
    },
    "mixed": {
        "basics": {"name": "Jordan Example", "title": ""},
        "summary": "",
        "experience": [
            {"company": "Acme", "title": "", "start_date": "2019", "end_date": ""},
            {"company": "Acme", "title": "Two", "start_date": "", "end_date": "2018"},
        ],
        "education": [{"institution": "U", "degree": ""}],
    },
}


@pytest.mark.parametrize("theme", ["plain", "coral", "onyx"])
@pytest.mark.parametrize("name", list(EMPTY_DRAFTS))
def test_a_content_full_of_empty_texts_prints_without_marks_exactly_what_it_did_before(name, theme):
    # The expectations were written down from the code before the places were added.
    recorded = json.loads((RECORDED / "empty_drafts.json").read_text())[f"{name}-{theme}"]
    content = EMPTY_DRAFTS[name]
    html = render_resume_html(content, content["basics"], theme)
    assert body_of(html) == recorded


# --- the second round: a position that says nothing, and an entry with no place ----------------------


def test_a_position_that_says_nothing_of_its_own_goes_when_saved_unless_it_is_alone_or_all_are_like_it():
    def tidy(experience):
        return content_rules.tidied("resume", {"basics": {"name": "A"}, "experience": experience})["experience"]

    acme = {"company": "Acme", "title": "Lead", "employer_group": "g"}
    blank = {"company": "Acme", "employer_group": "g"}
    assert tidy([acme, blank]) == [acme]
    assert tidy([blank, acme, {**blank}]) == [acme]
    # All of the group are like that: the first stays.
    assert tidy([blank, {**blank}, {"company": "Beta", "title": "T"}]) == [blank, {"company": "Beta", "title": "T"}]
    # Alone in its group, or without one, it stays; one with a line or a date of its own stays.
    assert tidy([blank]) == [blank]
    assert tidy([{"company": "Acme"}, {"company": "Acme"}]) == [{"company": "Acme"}, {"company": "Acme"}]
    assert tidy([acme, {**blank, "start_date": "2019"}]) == [acme, {**blank, "start_date": "2019"}]
    assert tidy([acme, {**blank, "employer_group": "other"}]) == [acme, {**blank, "employer_group": "other"}]
    # A company name no other entry of the group says is never taken away.
    beta = {"company": "Beta Labs", "employer_group": "g"}
    assert tidy([acme, beta]) == [acme, beta]
    nameless = {"title": "Lead", "employer_group": "g"}
    assert tidy([blank, nameless]) == [blank, nameless]
    assert tidy([acme, {**blank, "company": "Acme Inc."}]) == [acme]
    # The same rule for a site's content.
    site = content_rules.tidied("site", {"experience": [acme, {**blank, "current": True}]})
    assert site["experience"] == [acme]


@pytest.mark.parametrize("theme", VALID_THEMES)
def test_every_entry_has_at_least_one_place_even_when_its_fields_are_missing(theme):
    # Two positions under one heading, the second with nothing of its own.
    draft = {
        "experience": [
            {"company": "Acme", "title": "Lead", "start_date": "2019", "employer_group": "g"},
            {"company": "Acme", "employer_group": "g"},
        ],
        "skills": [{}, {"category": "Tools", "items": ["Git"]}],
    }
    html = render_resume_view(draft, theme)
    assert paths_of(html).count("experience.1.title") == 1
    assert '<span data-edit="skills.0.category"></span>' in html
    assert "skills.1.category" in paths_of(html)
    # Not when it has one already, and never without marks.
    own = {"experience": [{"company": "Acme", "title": "A", "employer_group": "g"}, {"company": "Acme", "bullets": ["x"], "employer_group": "g"}]}
    assert "experience.1.title" not in paths_of(render_resume_view(own, theme))
    plain = render_resume_html(draft, {}, theme)
    assert "data-edit" not in plain


def test_the_placeholder_names_of_the_admin_app_are_the_servers():
    from app.services import employers

    path = Path(__file__).resolve().parents[3] / "src-ui/src/components/page-editor/experience-rules.ts"
    if not path.exists():
        pytest.skip("no admin app in this image")
    found = re.search(r"PLACEHOLDER_NAMES[^=]*=\s*\[(.*?)\]", path.read_text(), re.DOTALL)
    if found is None:
        pytest.skip("experience-rules.ts has no PLACEHOLDER_NAMES yet")
    names = re.findall(r"""["']([^"']*)["']""", found.group(1))
    assert names
    assert sorted({employers.normalise_company(n) for n in names}) == sorted(employers.PLACEHOLDERS)
    forms = re.search(r"LEGAL_FORM_WORDS[^=]*=\s*\[(.*?)\]", path.read_text(), re.DOTALL)
    assert forms is not None
    assert sorted(re.findall(r"""["']([^"']*)["']""", forms.group(1))) == sorted(employers.LEGAL_FORMS)
