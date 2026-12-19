import asyncio
import json
import logging
import uuid
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest

from app.services import job_posting_extractor as extractor
from app.services.job_posting_extractor import (
    ExtractionFailed,
    build_extraction_prompt,
    extract_from_html,
    extract_from_text,
    extract_from_url,
    fetch_page,
    parse_extraction_response,
    to_draft,
)
from app.services.llm_service import LLMError

SAMPLE_EXTRACTION_JSON = json.dumps({
    "title": "Senior Backend Engineer",
    "company": "Acme Corp",
    "description": "We are looking for a senior backend engineer to join our platform team.",
    "requirements": {
        "required_skills": ["Python", "PostgreSQL", "Docker"],
        "preferred_skills": ["Kubernetes", "Go"],
        "experience_level": "5+ years",
        "qualifications": ["BS in Computer Science or equivalent"],
    },
})


class TestExtractFromHtml:
    def test_a_title_alone_is_no_text(self):
        assert extract_from_html("<html><head><title>Careers</title></head><body><div id='root'></div></body></html>") == ""
        page = "<html><head><title>Baker</title></head><body><p>Bake bread.</p></body></html>"
        assert extract_from_html(page) == "Baker\nBake bread."

    def test_strips_html_tags(self):
        html = "<html><body><h1>Job Title</h1><p>Description here.</p></body></html>"
        text = extract_from_html(html)
        assert "Job Title" in text
        assert "Description here" in text
        assert "<h1>" not in text

    def test_removes_script_and_style(self):
        html = "<html><body><script>var x=1;</script><style>.a{}</style><p>Content</p></body></html>"
        text = extract_from_html(html)
        assert "Content" in text
        assert "var x" not in text
        assert ".a{}" not in text

    def test_noscript_is_not_a_posting(self):
        html = "<html><body><noscript>Enable JavaScript to view this page</noscript></body></html>"
        assert extract_from_html(html) == ""


class TestBuildExtractionPrompt:
    def test_includes_raw_text(self):
        messages = build_extraction_prompt("Some job posting text about Python development")
        assert len(messages) == 2
        assert messages[0]["role"] == "system"
        assert "JSON" in messages[0]["content"]
        assert "Unknown" in messages[0]["content"]  # told not to write it
        assert messages[1]["role"] == "user"
        assert "Python development" in messages[1]["content"]


class TestParseExtractionResponse:
    def test_parses_valid_json(self):
        result = parse_extraction_response(SAMPLE_EXTRACTION_JSON)
        assert result["title"] == "Senior Backend Engineer"
        assert result["company"] == "Acme Corp"
        assert "Python" in result["requirements"]["required_skills"]

    def test_handles_markdown_code_block(self):
        wrapped = f"```json\n{SAMPLE_EXTRACTION_JSON}\n```"
        result = parse_extraction_response(wrapped)
        assert result["title"] == "Senior Backend Engineer"

    def test_fence_after_prose(self):
        wrapped = f"Here you go:\n```\n{SAMPLE_EXTRACTION_JSON}\n```\nHope it helps."
        assert parse_extraction_response(wrapped)["company"] == "Acme Corp"

    def test_prose_around_bare_json(self):
        assert parse_extraction_response(f"Sure! {SAMPLE_EXTRACTION_JSON} Anything else?")["title"].startswith("Senior")

    def test_raw_newline_in_a_string(self):
        assert parse_extraction_response('{"title": "Line one\nline two"}')["title"] == "Line one\nline two"

    def test_empty_object_is_an_answer(self):
        assert parse_extraction_response("{}") == {}

    def test_first_object_of_a_list(self):
        assert parse_extraction_response('[3, {"title": "A"}, {"title": "B"}]') == {"title": "A"}

    def test_an_object_in_prose_must_have_one_of_our_names(self):
        with pytest.raises(ExtractionFailed) as raised:
            parse_extraction_response('The salary is {"min": 1, "max": 2}.')
        assert raised.value.kind == "unreadable"

    @pytest.mark.parametrize(
        "answer",
        ["not json at all", "", "   ", "[1, 2]", '"title"', "42", "null", '{"title": "cut', "{" * 50 + "x", "[" * 100000],
    )
    def test_unreadable_answers(self, answer):
        with pytest.raises(ExtractionFailed) as raised:
            parse_extraction_response(answer)
        assert raised.value.kind == "unreadable"
        assert "not json" not in str(raised.value)


class TestAnswersInAnotherShape:
    REAL = {"title": "Baker", "company": "Oven Ltd", "description": "Bake."}

    @pytest.mark.parametrize(
        "answer",
        [
            json.dumps({"job_posting": REAL}),
            json.dumps({"postings": [REAL]}),
            json.dumps({"Title": "Baker", "Company": "Oven Ltd", "DESCRIPTION": "Bake."}),
            json.dumps([{"note": "x"}, REAL]),
            "```json\n{\"note\": 1}\n```\n```json\n" + json.dumps(REAL) + "\n```",
            'In the form {"title": "string"} this is: ' + json.dumps(REAL),
            json.dumps({**REAL, "title": "Cook"}) + " Corrected: " + json.dumps(REAL),
            '{"title": "string — the job title", "company": "string — the company name"} ' + json.dumps(REAL),
            json.dumps({"job": REAL, "requirements": {"skills": ["Rye"]}}),
        ],
    )
    def test_the_posting_is_found(self, answer):
        draft = to_draft(parse_extraction_response(answer), "raw")
        assert {name: draft[name] for name in self.REAL} == self.REAL


class TestToDraft:
    def test_whole_answer(self):
        draft = to_draft(json.loads(SAMPLE_EXTRACTION_JSON), "raw text", "https://example.com/j")
        assert draft["title"] == "Senior Backend Engineer"
        assert draft["requirements"]["required_skills"] == ["Python", "PostgreSQL", "Docker"]
        assert draft["raw_text"] == "raw text"
        assert draft["source_url"] == "https://example.com/j"

    @pytest.mark.parametrize("value", [3, None, ["Engineer"], {"a": "b"}, True])
    def test_wrong_type_gives_an_empty_title_and_company(self, value):
        draft = to_draft({"title": value, "company": value}, "raw")
        assert draft["title"] == "" and draft["company"] == ""

    @pytest.mark.parametrize("value", [3, None, {"a": "b"}, [1, 2], ""])
    def test_wrong_description_is_the_raw_text(self, value):
        assert to_draft({"description": value}, "the whole text")["description"] == "the whole text"

    def test_a_list_of_lines_is_a_description(self):
        assert to_draft({"description": ["One.", " ", "Two."]}, "raw")["description"] == "One.\nTwo."

    @pytest.mark.parametrize(
        "word", ["Unknown", "unknown.", "N/A", "n/a", "None", "null", "Not specified", "(not provided)", "[Not Mentioned]", "Unspecified", "-"]
    )
    def test_placeholder_words_are_empty(self, word):
        draft = to_draft({"title": word, "company": word, "description": word}, "raw")
        assert draft["title"] == "" and draft["company"] == ""
        assert draft["description"] == "raw"

    def test_real_names_that_look_close_stay(self):
        draft = to_draft({"title": "Unknown Pleasures Curator", "company": "Confidential"}, "raw")
        assert draft["title"] == "Unknown Pleasures Curator"
        assert draft["company"] == "Confidential"

    def test_title_is_tidied_and_cut(self):
        draft = to_draft({"title": "  Senior\n  Engineer\x00 ", "company": "A" * 400}, "raw")
        assert draft["title"] == "Senior Engineer"
        assert len(draft["company"]) == 255

    def test_lone_surrogate_and_nul_go(self):
        draft = to_draft({"title": "Dev\ud83d", "description": "Build\x00 it"}, "raw\x00")
        assert draft["title"] == "Dev" and draft["description"] == "Build it" and draft["raw_text"] == "raw"

    def test_requirements_keep_every_text_and_number(self):
        draft = to_draft(
            {"requirements": {"skills": ["Python", 3, None, "n/a"], "level": "Senior", "years": 5, "extra": {"a": 1}, "none": []}},
            "raw",
        )
        assert draft["requirements"] == {"skills": ["Python", "3"], "level": "Senior", "years": "5", "extra": ["1"]}

    @pytest.mark.parametrize("value", [None, True, "", [], ["n/a"], {}, {"a": None}, float("nan")])
    def test_requirements_with_nothing_left_are_null(self, value):
        assert to_draft({"requirements": value}, "raw")["requirements"] is None

    @pytest.mark.parametrize(
        "value,expected",
        [
            (["Rye", "Ovens"], {"qualifications": ["Rye", "Ovens"]}),
            ("Three years", {"qualifications": ["Three years"]}),
            ({"skills": [{"name": "Rye"}]}, {"skills": ["Rye"]}),
        ],
    )
    def test_requirements_in_another_shape_are_kept(self, value, expected):
        assert to_draft({"requirements": value}, "raw")["requirements"] == expected

    @pytest.mark.parametrize("value", [["tail", {"t": "x"}], {"intro": "x"}])
    def test_a_description_partly_unreadable_is_the_whole_text(self, value):
        assert to_draft({"description": value}, "raw")["description"] == "raw"

    @pytest.mark.parametrize(
        "value", ["Not specified in the posting", "<UNKNOWN>", "Unknown Company", "string", "\u200b", "--", "?"]
    )
    def test_more_words_for_nothing(self, value):
        assert to_draft({"company": value}, "raw")["company"] == ""

    @pytest.mark.parametrize("value", ["Unknown Worlds", "Nil Ovens", "Not Just Bread", "Confidential", "株式会社パン"])
    def test_names_that_look_like_it_stay(self, value):
        assert to_draft({"company": value}, "raw")["company"] == value

    def test_a_very_long_address_is_not_kept(self):
        assert to_draft({}, "raw", "https://example.com/" + "a" * 2100)["source_url"] is None


def _page(status=200, text="<html><body><p>Hiring a planner.</p></body></html>", content_type="text/html; charset=utf-8"):
    async def get(url):
        return httpx.Response(status, text=text, headers={"content-type": content_type} if content_type else {})

    return get


def _raises(error):
    async def get(url):
        raise error

    return get


class TestAddress:
    @pytest.mark.parametrize(
        "given,expected",
        [
            ("example.com/jobs/1", "https://example.com/jobs/1"),
            ("  http://127.0.0.1:8080/x  ", "http://127.0.0.1:8080/x"),
            ("http://localhost:3000/p", "http://localhost:3000/p"),
            ("localhost:3000/p", "https://localhost:3000/p"),
            ("https://example.com/jobs?q=night baker", "https://example.com/jobs?q=night%20baker"),
            ("example.com/a b", "https://example.com/a%20b"),
            ("https://jobs.my_bakery.com./1", "https://jobs.my_bakery.com./1"),
            ("http://[::1]:8080/x", "http://[::1]:8080/x"),
        ],
    )
    def test_addresses(self, given, expected):
        assert extractor._address(given)[0] == expected

    @pytest.mark.parametrize(
        "given",
        ["", "   ", "ftp://example.com/x", "not an address", "jane@example.com", "https://", "mailto:a@b.co",
         "http://exa mple.com", "https://example.com:notaport/", "https://[::1", "https://" + "a" * 3000],
    )
    def test_not_addresses(self, given):
        with pytest.raises(ExtractionFailed) as raised:
            extractor._address(given)
        assert raised.value.kind == "not_address"


class TestFetchPage:
    @pytest.mark.asyncio
    async def test_reads_a_page(self):
        with patch.object(extractor, "_get", _page()):
            url, host, text = await fetch_page("example.com/jobs/1")
        assert (url, host, text) == ("https://example.com/jobs/1", "example.com", "Hiring a planner.")

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "status,kind", [(401, "refused"), (403, "refused"), (429, "refused"), (999, "refused"), (404, "not_found"),
                        (410, "not_found"), (500, "site_fault"), (503, "site_fault"), (304, "refused")]
    )
    async def test_statuses(self, status, kind):
        with patch.object(extractor, "_get", _page(status)):
            with pytest.raises(ExtractionFailed) as raised:
                await fetch_page("https://example.com/x")
        assert raised.value.kind == kind and raised.value.status == status

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "error,kind",
        [
            (httpx.ConnectError("refused"), "unreachable"),
            (httpx.ReadError("reset"), "unreachable"),
            (httpx.ConnectTimeout("slow"), "timeout"),
            (httpx.ReadTimeout("slow"), "timeout"),
            (httpx.TooManyRedirects("loop"), "redirects"),
            (httpx.InvalidURL("bad"), "unreachable"),
            (httpx.UnsupportedProtocol("a redirect to ftp"), "unreachable"),
            (UnicodeError("label"), "unreachable"),
        ],
    )
    async def test_errors(self, error, kind):
        with patch.object(extractor, "_get", _raises(error)):
            with pytest.raises(ExtractionFailed) as raised:
                await fetch_page("https://example.com/x")
        assert raised.value.kind == kind
        assert "slow" not in str(raised.value) and "loop" not in str(raised.value)

    @pytest.mark.asyncio
    async def test_the_whole_fetch_has_a_limit(self):
        async def slow(url):
            await asyncio.sleep(5)

        with patch.object(extractor, "FETCH_SECONDS", 0.05), patch.object(extractor, "_get", slow):
            with pytest.raises(ExtractionFailed) as raised:
                await fetch_page("https://example.com/x")
        assert raised.value.kind == "timeout"

    @pytest.mark.asyncio
    async def test_a_cancelled_fetch_is_not_swallowed(self):
        async def forever(url):
            await asyncio.sleep(30)

        task = asyncio.ensure_future(fetch_page("https://example.com/x"))
        with patch.object(extractor, "_get", forever):
            await asyncio.sleep(0.05)
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task

    @pytest.mark.asyncio
    @pytest.mark.parametrize("content_type", ["application/pdf", "image/png", "application/octet-stream"])
    async def test_a_file_is_not_a_page(self, content_type):
        with patch.object(extractor, "_get", _page(content_type=content_type, text="%PDF-1.4")):
            with pytest.raises(ExtractionFailed) as raised:
                await fetch_page("https://example.com/x.pdf")
        assert raised.value.kind == "not_page"

    @pytest.mark.asyncio
    @pytest.mark.parametrize("text", ["", "   \n", "<html><body><script>var a = 1;</script></body></html>"])
    async def test_no_text(self, text):
        with patch.object(extractor, "_get", _page(text=text)):
            with pytest.raises(ExtractionFailed) as raised:
                await fetch_page("https://example.com/x")
        assert raised.value.kind == "empty_page"

    def test_every_sentence_says_what_to_do_next(self):
        for kind, sentence in extractor.SENTENCES.items():
            assert "Manual Entry" in sentence, kind


class TestExtractFromUrl:
    @pytest.mark.asyncio
    async def test_fetches_and_extracts(self):
        with (
            patch.object(extractor, "_get", _page(text="<html><body><h1>Senior Engineer</h1><p>Build things.</p></body></html>")),
            patch.object(extractor, "llm_service") as mock_llm,
        ):
            mock_llm.LLMError = LLMError
            mock_llm.complete = AsyncMock(return_value=SAMPLE_EXTRACTION_JSON)
            result = await extract_from_url(
                url="https://example.com/jobs/123", model="m", user_id=MagicMock(), db=AsyncMock()
            )
        assert result["title"] == "Senior Backend Engineer"
        assert result["source_url"] == "https://example.com/jobs/123"
        assert "Senior Engineer" in result["raw_text"]

    @pytest.mark.asyncio
    async def test_an_unforeseen_error_is_named_by_class_only(self, caplog):
        caplog.set_level(logging.DEBUG)
        marker = "zq-secret-words"
        with (
            patch.object(extractor, "_get", _page()),
            patch.object(extractor, "llm_service") as mock_llm,
        ):
            mock_llm.LLMError = LLMError
            mock_llm.complete = AsyncMock(side_effect=KeyError(marker))
            with pytest.raises(ExtractionFailed) as raised:
                await extract_from_url("https://example.com/p/q?t=" + marker, "m", uuid.uuid4(), AsyncMock())
        assert raised.value.kind == "other" and marker not in str(raised.value)
        assert raised.value.__cause__ is None and raised.value.__suppress_context__
        logged = " ".join(r.getMessage() for r in caplog.records)
        assert "other" in logged and "KeyError" in logged and marker not in logged and "/p/q" not in logged
        assert "host example.com" in logged

    @pytest.mark.asyncio
    async def test_a_cancelled_call_is_not_swallowed(self):
        with (
            patch.object(extractor, "_get", _page()),
            patch.object(extractor, "llm_service") as mock_llm,
        ):
            mock_llm.LLMError = LLMError
            mock_llm.complete = AsyncMock(side_effect=asyncio.CancelledError())
            with pytest.raises(asyncio.CancelledError):
                await extract_from_url("https://example.com/x", "m", uuid.uuid4(), AsyncMock())


class TestExtractFromText:
    @pytest.mark.asyncio
    async def test_parses_text(self):
        with patch.object(extractor, "llm_service") as mock_llm:
            mock_llm.LLMError = LLMError
            mock_llm.complete = AsyncMock(return_value=SAMPLE_EXTRACTION_JSON)
            result = await extract_from_text(
                raw_text="Senior Engineer at Acme. Requirements: Python.", model="m", user_id=MagicMock(), db=AsyncMock()
            )
        assert result["title"] == "Senior Backend Engineer"
        assert result["raw_text"] == "Senior Engineer at Acme. Requirements: Python."
        assert result["source_url"] is None

    @pytest.mark.asyncio
    @pytest.mark.parametrize("blank", ["", "   \n\t", "\x00\x00", "\ud83d"])
    async def test_blank_text_asks_no_model(self, blank):
        with patch.object(extractor, "llm_service") as mock_llm:
            mock_llm.LLMError = LLMError
            mock_llm.complete = AsyncMock(return_value="{}")
            with pytest.raises(ExtractionFailed) as raised:
                await extract_from_text(blank, "m", uuid.uuid4(), AsyncMock())
        assert raised.value.kind == "blank"
        mock_llm.complete.assert_not_called()

    @pytest.mark.asyncio
    async def test_a_model_error_keeps_its_kind_and_sentence(self):
        with patch.object(extractor, "llm_service") as mock_llm:
            mock_llm.LLMError = LLMError
            mock_llm.complete = AsyncMock(side_effect=LLMError("The key was not accepted.", "key_refused"))
            with pytest.raises(ExtractionFailed) as raised:
                await extract_from_text("Planner wanted.", "m", uuid.uuid4(), AsyncMock())
        assert raised.value.kind == "key_refused" and raised.value.sentence == "The key was not accepted."


def test_a_posting_that_stands_only_in_noscript_is_read():
    page = "<html><head><title>Baker</title></head><body><noscript><p>%s</p></noscript></body></html>"
    assert "Bake bread" in extract_from_html(page % ("Bake bread. " * 30))
    assert extract_from_html(page % "Enable JavaScript to run this app.") == ""


@pytest.mark.asyncio
async def test_the_ai_call_ends_at_its_limit_whatever_the_library_does():
    async def complete(*args, **kwargs):
        await asyncio.sleep(5)

    with patch.object(extractor, "AI_SECONDS", 0.05), patch.object(extractor.llm_service, "complete", complete):
        with pytest.raises(ExtractionFailed) as raised:
            await extract_from_text("Bake bread.", "openai/x", uuid.uuid4(), MagicMock())
    assert raised.value.kind == "ai_timeout"
