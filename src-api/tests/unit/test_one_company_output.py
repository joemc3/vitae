"""Positions at one employer, in what goes to the generator, to a model and onto a resume.

Invented data only.
"""

import json
from unittest.mock import AsyncMock, patch
import uuid

import pytest

from app.services import resume_generator, profile_tailor
from app.services.profile_transform import transform_profile_for_generator
from app.services.resume_generator import VALID_THEMES, render_resume_html

BASICS = {"name": "Jordan Example", "title": "Platform Engineer", "email": "jordan@example.com"}

PROFILE = {
    "basics": BASICS,
    "experience": [
        {
            "company": "Northwind Works",
            "title": "Lead Engineer",
            "start_date": "2021-03",
            "current": True,
            "highlights": ["Led the build system move."],
        },
        {"company": "Fernhill Studio", "title": "Junior Developer", "start_date": "2015", "end_date": "2017-05"},
        {
            "company": "Northwind Works, Inc.",
            "title": "Engineer",
            "start_date": "2017-06",
            "end_date": "2021-02",
            "highlights": ["Built the billing service."],
        },
    ],
}


def transformed(profile=PROFILE):
    return transform_profile_for_generator(profile, "onyx", "portfolio")


class TestSiteInput:
    def test_the_flat_list_stays_and_the_groups_are_added(self):
        data = transformed()
        assert [e["title"] for e in data["workExperience"]] == ["Lead Engineer", "Junior Developer", "Engineer"]
        groups = data["workExperienceGroups"]
        assert [g["company"] for g in groups] == ["Northwind Works", "Fernhill Studio"]
        assert [p["title"] for p in groups[0]["positions"]] == ["Lead Engineer", "Engineer"]
        assert [p["showCompany"] for p in groups[0]["positions"]] == [False, False]

    def test_a_position_stored_under_a_really_different_name_shows_it(self):
        profile = {
            "experience": [
                {"company": "Northwind", "title": "A", "employer_group": "x"},
                {"company": "Harbor Light", "title": "B", "employer_group": "x"},
            ]
        }
        [group] = transformed(profile)["workExperienceGroups"]
        assert group["company"] == "Northwind"
        assert [p["showCompany"] for p in group["positions"]] == [False, True]
        assert group["positions"][1]["company"] == "Harbor Light"

    def test_employer_group_never_reaches_the_generator(self):
        profile = {"experience": [{"company": "A", "title": "x", "employer_group": "secret-group-value"}]}
        assert "secret-group-value" not in json.dumps(transformed(profile))
        assert "employer_group" not in json.dumps(transformed(profile))

    def test_no_experience(self):
        assert transformed({"basics": BASICS})["workExperienceGroups"] == []

    @pytest.mark.parametrize("experience", ["text", 5, {"a": 1}, [None, "x", 5]])
    def test_what_a_model_may_return_does_not_raise(self, experience):
        assert transformed({"experience": experience})["workExperienceGroups"] == []


CONTENT = {
    "summary": "Builds dependable platforms.",
    "experience": [
        {"company": "Northwind Works", "title": "Lead Engineer", "start_date": "2021-03", "end_date": None, "bullets": ["Led it."]},
        {"company": "Fernhill Studio", "title": "Junior Developer", "start_date": "2015", "end_date": "2017-05", "bullets": ["Built sites."]},
        {"company": "Northwind Works Inc", "title": "Engineer", "start_date": "2017-06", "end_date": "2021-02", "bullets": ["Billing."]},
    ],
}


def body(html: str) -> str:
    return html[html.index("<body") :]


class TestResumeMarkup:
    @pytest.mark.parametrize("theme", VALID_THEMES)
    def test_the_company_is_a_heading_with_its_positions_below(self, theme):
        html = body(render_resume_html(CONTENT, BASICS, theme))
        assert html.count('class="employer-name"') == 1
        assert html.count('class="position"') == 2
        heading, lead, engineer = (html.index(x) for x in ("employer-name", "Lead Engineer", "Engineer</span>"))
        assert heading < lead < engineer
        # the company is not repeated on each position, and the other company stays as before
        assert html.count("Northwind Works") == 1
        assert html.count('class="entry"') == 1
        assert "Fernhill Studio" in html

    @pytest.mark.parametrize("theme", VALID_THEMES)
    def test_the_styles_of_grouping_are_only_there_when_it_is(self, theme):
        grouped = render_resume_html(CONTENT, BASICS, theme)
        single = render_resume_html({"experience": CONTENT["experience"][:2]}, BASICS, theme)
        assert ".employer-name" in grouped and "break-after: avoid" in grouped
        assert ".employer-name" not in single

    def test_positions_inside_a_company_are_in_date_order(self):
        content = {"experience": [
            {"company": "A", "title": "Early", "start_date": "2010", "end_date": "2012"},
            {"company": "A", "title": "Current", "start_date": "2019"},
            {"company": "A", "title": "Middle", "start_date": "2013", "end_date": "2018"},
        ]}
        html = body(render_resume_html(content, BASICS, "plain"))
        assert [html.index(t) for t in ("Current", "Middle", "Early")] == sorted(html.index(t) for t in ("Current", "Middle", "Early"))

    def test_a_position_without_any_date_prints_none(self):
        content = {"experience": [
            {"company": "A", "title": "Undated one", "bullets": ["x"]},
            {"company": "B", "title": "Undated two"},
            {"company": "B", "title": "Dated", "start_date": "2020"},
        ]}
        html = body(render_resume_html(content, BASICS, "plain"))
        assert html.count("Present") == 1  # only the dated, still running one
        assert html.count('class="entry-date"') == 1

    def test_a_dated_position_prints_as_before(self):
        content = {"experience": [{"company": "A", "title": "T", "start_date": "2020", "end_date": None}]}
        assert "2020 – Present" in render_resume_html(content, BASICS, "plain")
        content = {"experience": [{"company": "A", "title": "T", "end_date": "2019"}]}
        assert '<span class="entry-date">2019</span>' in render_resume_html(content, BASICS, "plain")

    def test_the_profile_grouping_comes_back_to_what_the_model_wrote(self):
        profile_experience = [
            {"company": "Northwind", "title": "A", "start_date": "2020", "employer_group": "x"},
            {"company": "Harbor Light", "title": "B", "start_date": "2018", "end_date": "2019", "employer_group": "x"},
        ]
        content = {"experience": [
            {"company": "Harbor Light", "title": "B", "start_date": "2018", "end_date": "2019"},
            {"company": "Northwind", "title": "A", "start_date": "2020"},
        ]}
        html = body(render_resume_html(content, BASICS, "plain", profile_experience))
        assert html.count('class="employer-name"') == 1
        assert "employer_group" not in html and "original-" not in html
        # the heading is the name on the first position shown; the other, really different, says its own
        assert '<div class="employer-name">Northwind</div>' in html
        assert '<span class="entry-subtitle"> — Harbor Light</span>' in html
        # without the profile's grouping the two stay apart
        assert 'class="employer-name"' not in render_resume_html(content, BASICS, "plain")

    def test_malformed_experience_does_not_raise(self):
        for experience in ("text", 5, [None, "x", 5, {"company": 5, "title": ["x"]}]):
            render_resume_html({"experience": experience}, BASICS, "plain")


def filler(n: int) -> list[dict]:
    return [
        {"company": f"Filler {i} Company", "title": "Role", "start_date": "2000", "end_date": "2001",
         "bullets": ["One line of text.", "Another line of text."]}
        for i in range(n)
    ]


def _load_weasyprint():
    """Import WeasyPrint, finding Homebrew's libraries on a Mac, where they are not on the default path.

    A machine without them (pango) skips the test; the image has them.
    """
    try:
        from weasyprint import HTML  # noqa: F401
        return
    except OSError:
        pass
    import cffi

    real = cffi.FFI.dlopen

    def dlopen(self, name, *args, **kwargs):
        for folder in ("/opt/homebrew/lib", "/usr/local/lib"):
            try:
                return real(self, f"{folder}/{name}", *args, **kwargs)
            except OSError:
                continue
        return real(self, name, *args, **kwargs)

    cffi.FFI.dlopen = dlopen
    try:
        from weasyprint import HTML  # noqa: F401
    except OSError as e:
        pytest.skip(f"WeasyPrint's system libraries are not here: {e}")
    finally:
        cffi.FFI.dlopen = real


@pytest.mark.parametrize("theme", resume_generator.VALID_THEMES)
def test_every_theme_makes_a_pdf(theme):
    """Once the style sheets were escaped like text, and a font import with &#39; in it ended the PDF."""
    import fitz

    _load_weasyprint()
    from weasyprint import HTML

    def no_network(url, *args, **kwargs):
        raise OSError("no network in tests")

    content = {"experience": [
        {"company": "Zeta Holdings", "title": "Second Role", "start_date": "2013", "end_date": None, "bullets": ["x"]},
        {"company": "Zeta", "title": "First Role", "start_date": "2010", "end_date": "2012", "bullets": ["y"]},
        {"company": "Zeta Holdings Inc.", "title": "Trainee", "start_date": "2008", "end_date": "2010", "bullets": ["z"]},
    ]}
    html = render_resume_html(content, BASICS, theme)
    pdf = HTML(string=html, url_fetcher=no_network).write_pdf()
    text = "".join(page.get_text() for page in fitz.open(stream=pdf, filetype="pdf"))
    assert "Second Role" in text and "Trainee" in text
    assert "•" in text  # the bullet sign is a quoted string in base.css


def test_a_company_heading_is_never_left_alone_at_the_foot_of_a_page():
    """Whatever the page break falls on, the heading shares its page with a position.

    The plain theme only: the others ask the network for their fonts.
    """
    import fitz

    _load_weasyprint()
    theme = "plain"

    checked_breaks = 0
    for n in range(9, 20):
        content = {"experience": filler(n) + [
            {"company": "Zeta Holdings", "title": "Second Role", "start_date": "2010", "end_date": "2012", "bullets": ["x"]},
            {"company": "Zeta Holdings", "title": "First Role", "start_date": "2013", "end_date": "2015", "bullets": ["y"]},
        ]}
        pdf = resume_generator.render_pdf(render_resume_html(content, BASICS, theme))
        pages = [page.get_text() for page in fitz.open(stream=pdf, filetype="pdf")]
        where = [i for i, text in enumerate(pages) if "Zeta Holdings" in text]
        assert len(where) == 1
        assert "First Role" in pages[where[0]], (n, "the heading is on a page without its first position")
        checked_breaks += where[0]
    assert checked_breaks > 0  # the sweep did cross a page break


class TestWhatAModelIsSent:
    PROFILE = {
        "basics": BASICS,
        "experience": [
            {"company": "A", "title": "T", "employer_group": "never-in-a-prompt"},
            {"company": "B", "title": "U"},
        ],
    }

    def test_resume_prompts_do_not_carry_the_field(self):
        general = resume_generator.build_general_prompt(self.PROFILE, 2)
        targeted = resume_generator.build_targeted_prompt(self.PROFILE, {"title": "x", "company": "y"}, 1)
        for messages in (general, targeted):
            text = json.dumps(messages)
            assert "never-in-a-prompt" not in text and "employer_group" not in text
        assert self.PROFILE["experience"][0]["employer_group"] == "never-in-a-prompt"

    def test_the_prompts_ask_for_one_entry_per_position_with_the_name_as_given(self):
        for prompt in (resume_generator.GENERAL_SYSTEM_PROMPT, resume_generator.TARGETED_SYSTEM_PROMPT, profile_tailor.TAILORING_SYSTEM_PROMPT):
            assert "one experience entry per position" in prompt and "exactly as given" in prompt

    def test_the_tailoring_prompt_does_not_carry_the_field(self):
        text = json.dumps(profile_tailor.build_tailoring_prompt(self.PROFILE, {"title": "x"}))
        assert "never-in-a-prompt" not in text

    async def test_a_tailored_profile_gets_the_grouping_back_and_keeps_nothing_of_the_models(self):
        original = {
            "basics": BASICS,
            "experience": [
                {"company": "Northwind", "title": "A", "start_date": "2020", "employer_group": "mine"},
                {"company": "Harbor Light", "title": "B", "start_date": "2018", "employer_group": "mine"},
            ],
        }
        reply = {"basics": BASICS, "experience": [
            {"company": "Harbor Light", "title": "B", "start_date": "2018", "employer_group": "invented"},
            {"company": "Northwind", "title": "A", "start_date": "2020"},
        ]}
        sent = []

        async def complete(model, messages, *args, **kwargs):
            sent.append(json.dumps(messages))
            return json.dumps(reply)

        with patch("app.services.profile_tailor.llm_service.complete", complete):
            tailored = await profile_tailor.tailor_profile(original, {"title": "x"}, "m", uuid.uuid4(), AsyncMock())
        assert "mine" not in sent[0]
        [group] = transformed(tailored)["workExperienceGroups"]
        assert [p["title"] for p in group["positions"]] == ["A", "B"]
        assert "employer_group" not in json.dumps(transformed(tailored))
