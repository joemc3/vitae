"""Which work entries are one employer, and in what order they are shown. Invented data."""

import pytest

from app.services import employers
from app.services.employers import (
    group_indexes,
    heading,
    normalise_company,
    normalise_text,
    parse_date,
    shows_own_company,
    strip_groups,
    with_groups_from,
)


def job(company, title="Engineer", start=None, end=None, **more):
    return {"company": company, "title": title, "start_date": start, "end_date": end, **more}


class TestSameCompany:
    @pytest.mark.parametrize(
        "names",
        [
            ["ACME, Inc.", "Acme", "The  acme co."],
            ["Acme", "ACME", "acme"],
            ["Café Noir", "Cafe Noir", "CAFÉ NOIR"],
            ["Smith & Sons", "Smith and Sons", "Smith &  Sons Ltd"],
            ["Acme LLC", "Acme Limited"],
            ["Northwind Works Co. Inc.", "Northwind Works"],
            ["O'Brien Labs", "OBrien Labs", "O\u2019Brien Labs"],
            ["Acme-Corp", "Acme Corp", "Acme"],
        ],
    )
    def test_equal_after_the_rule(self, names):
        assert len({normalise_company(n) for n in names}) == 1

    @pytest.mark.parametrize(
        "pair",
        [
            ("Acme Labs", "Acme"),
            ("Acme (Boston)", "Acme"),
            ("Meta", "Facebook"),
            ("Acme Systems", "Acme Services"),
        ],
    )
    def test_kept_apart(self, pair):
        assert normalise_company(pair[0]) != normalise_company(pair[1])

    @pytest.mark.parametrize(
        "pair",
        [
            ("C", "C++"),
            ("C", "C#"),
            ("C++", "C#"),
            ("Disney", "Disney+"),
            ("A+", "A"),
            ("\u30ac\u30b9", "\u30ab\u30b9"),  # voicing mark: ガス and カス
            ("\u30d1\u30d1", "\u30cf\u30cf"),
            ("\u091f\u093e\u091f\u093e", "\u091f\u0940\u091f\u0940"),  # vowel signs: टाटा and टीटी
        ],
    )
    def test_marks_and_symbols_that_make_a_name_another_keep_it_apart(self, pair):
        assert normalise_company(pair[0]) != normalise_company(pair[1])

    @pytest.mark.parametrize(
        "names",
        [
            ["Caf\u00e9", "Cafe", "Cafe\u0301"],
            ["\u30ac\u30b9", "\u30ab\u3099\u30b9"],  # composed and decomposed
            ["\u0915\u093c\u0902\u092a\u0928\u0940", "\u0958\u0902\u092a\u0928\u0940"],  # nukta composed or not
            ["\u0411\u043e\u0301\u0440", "\u0411\u043e\u0440"],  # Cyrillic accent dropped
            ["\u03ac\u03bb\u03c6\u03b1", "\u03b1\u03bb\u03c6\u03b1"],  # Greek accent dropped
        ],
    )
    def test_spellings_of_the_same_name_are_equal(self, names):
        assert len({normalise_company(n) for n in names}) == 1

    def test_normalise_text_folds_the_same_way(self):
        assert normalise_text("Caf\u00e9 Lead") == normalise_text("cafe lead")
        assert normalise_text("C++ Developer") != normalise_text("C Developer")
        assert normalise_text("\u30ac\u30b9") != normalise_text("\u30ab\u30b9")
        assert normalise_text("\u30ac\u30b9") == normalise_text("\u30ab\u3099\u30b9")

    def test_a_name_that_is_only_a_legal_form_keeps_it(self):
        assert normalise_company("Inc.") == "inc"
        assert normalise_company("The Company") == "company"
        assert normalise_company("The") == "the"

    @pytest.mark.parametrize("name", [None, "", "   ", 5, ["Acme"], {"a": 1}])
    def test_no_name(self, name):
        assert normalise_company(name) == ""

    def test_entries_group_by_the_rule(self):
        experience = [job("ACME, Inc."), job("Other"), job("acme"), job("The Acme Co.")]
        assert group_indexes(experience) == [[0, 2, 3], [1]]

    def test_companies_stand_where_their_first_position_stands(self):
        experience = [job("Beta"), job("Alpha"), job("Beta"), job("Gamma")]
        assert [min(g) for g in group_indexes(experience)] == [0, 1, 3]

    def test_entries_without_a_company_are_alone(self):
        experience = [job(""), job(None), job("  "), job("A"), {"title": "No company key"}]
        groups = group_indexes(experience)
        assert sorted(map(sorted, groups)) == [[0], [1], [2], [3], [4]]


class TestByHand:
    def test_the_group_alone_decides_together(self):
        experience = [job("Northwind", employer_group="x"), job("Harbor Light", employer_group="x")]
        assert group_indexes(experience) == [[0, 1]]

    def test_the_group_alone_decides_apart(self):
        experience = [job("Acme", employer_group="a"), job("Acme", employer_group="b")]
        assert len(group_indexes(experience)) == 2

    def test_a_grouped_entry_is_not_pulled_in_by_name(self):
        experience = [job("Acme", employer_group="x"), job("Acme"), job("Acme")]
        groups = group_indexes(experience)
        assert sorted(map(sorted, groups)) == [[0], [1, 2]]

    def test_an_entry_without_a_group_is_not_pulled_into_a_named_group_by_name(self):
        experience = [job("Acme"), job("Other", employer_group="x"), job("Acme Inc", employer_group="x")]
        assert sorted(map(sorted, group_indexes(experience))) == [[0], [1, 2]]

    def test_empty_company_and_no_group_is_alone_even_beside_a_group(self):
        experience = [job("", employer_group="x"), job("", ), job("Acme", employer_group="x")]
        assert sorted(map(sorted, group_indexes(experience))) == [[0, 2], [1]]

    @pytest.mark.parametrize("value", ["", "   ", None, 5, ["x"]])
    def test_a_value_that_is_not_text_is_not_a_group(self, value):
        experience = [job("Acme", employer_group=value), job("Acme")]
        assert len(group_indexes(experience)) == 1

    def test_together_again(self):
        experience = [job("A", employer_group="g"), job("B", employer_group="g")]
        experience[1]["employer_group"] = None
        assert len(group_indexes(experience)) == 2
        # Both without a value, and the same name: the automatic rule joins them again.
        experience[0]["employer_group"] = None
        experience[1]["company"] = "A"
        assert len(group_indexes(experience)) == 1


class TestDates:
    @pytest.mark.parametrize(
        "text, expected",
        [
            ("2015", (2015, None)),
            ("2015-03", (2015, 3)),
            ("2015-3", (2015, 3)),
            ("03/2015", (2015, 3)),
            ("3/2015", (2015, 3)),
            ("March 2015", (2015, 3)),
            ("Mar 2015", (2015, 3)),
            ("Sept. 2015", (2015, 9)),
            ("march 3, 2015", (2015, 3)),
            ("2015-03-14", (2015, 3)),
            (" 2015 ", (2015, None)),
        ],
    )
    def test_read(self, text, expected):
        assert parse_date(text) == expected

    @pytest.mark.parametrize(
        "text", [None, "", "Present", "spring 2015", "13/2015", "2015-13", "99", "1850", 2015, "sometime"]
    )
    def test_not_read(self, text):
        assert parse_date(text) is None


class TestOrderInsideACompany:
    def order(self, *entries):
        [group] = group_indexes(list(entries))
        return group

    def test_current_first_then_end_date_then_start_date(self):
        got = self.order(
            job("A", "old", "2010", "2012"),
            job("A", "newer ended", "2013", "2018-05"),
            job("A", "current", "2019", None),
            job("A", "same end, later start", "2014", "2018-05"),
        )
        assert got == [2, 3, 1, 0]

    def test_current_flag_and_present_word_count(self):
        got = self.order(
            job("A", "ended", "2015", "2020"),
            job("A", "flag", "2016", "2017", current=True),
            job("A", "word", "2021", "Present"),
        )
        assert got == [2, 1, 0]

    def test_among_current_the_later_start_first(self):
        assert self.order(job("A", "x", "2015"), job("A", "y", "2019")) == [1, 0]

    def test_unreadable_or_missing_dates_come_last_in_stored_order(self):
        got = self.order(
            job("A", "none"),
            job("A", "spring", "spring 2015", "autumn 2016"),
            job("A", "dated", "2015", "2016"),
            job("A", "none too"),
        )
        assert got == [2, 0, 1, 3]

    def test_a_year_alone_as_an_end_means_the_end_of_that_year(self):
        got = self.order(job("A", "year", "2010", "2015"), job("A", "month", "2012", "2015-06"))
        assert got == [0, 1]

    def test_somebody_who_came_back(self):
        got = self.order(
            job("A", "first stint", "2010", "2013"),
            job("A", "away"),
            job("A", "second stint", "2019", None),
        )
        assert got == [2, 0, 1]

    def test_ties_keep_stored_order(self):
        assert self.order(job("A", "a", "2015", "2016"), job("A", "b", "2015", "2016")) == [0, 1]


class TestHeading:
    def test_the_name_on_the_first_position_shown(self):
        """The newest name, as on the Profile page: positions under an old name say so themselves."""
        experience = [job("Northwind"), job("Harbor Light")]
        assert heading(experience, [1, 0]) == "Harbor Light"

    def test_skips_a_position_without_a_name(self):
        assert heading([job(""), job("Acme")], [0, 1]) == "Acme"

    def test_a_really_different_name_shows_itself(self):
        assert shows_own_company(job("Harbor Light"), "Northwind") is True
        assert shows_own_company(job("ACME inc"), "Acme") is False
        assert shows_own_company(job(""), "Acme") is False
        assert shows_own_company("not a dict", "Acme") is False


class TestMalformedInput:
    @pytest.mark.parametrize("experience", [None, "text", 5, {"company": "A"}])
    def test_experience_that_is_not_a_list(self, experience):
        assert group_indexes(experience) == []

    def test_entries_that_are_not_dicts_stand_alone(self):
        experience = ["text", None, 7, job("A"), ["A"], job(5), job(["A"])]
        groups = group_indexes(experience)
        assert sorted(i for g in groups for i in g) == list(range(7))
        assert len(groups) == 7

    def test_dates_of_the_wrong_type_do_not_raise(self):
        entries = [job("A", start=2015, end={"y": 1}), job("A", start=["x"], end=True, current="yes")]
        assert sorted(group_indexes(entries)[0]) == [0, 1]

    def test_returned_entries_of_any_shape_do_not_raise(self):
        original = [job("Acme", "Lead", "2020", employer_group="x")]
        for returned in (None, "x", 5, [None, "x", 5, [], {"company": 5}, {"company": ["A"]}, {}]):
            with_groups_from(returned, original)
        assert with_groups_from([job("Acme", "Lead", "2020")], "not a list") == [job("Acme", "Lead", "2020")]
        assert with_groups_from([job("Acme", "Lead", "2020")], [None, "x", 5]) == [job("Acme", "Lead", "2020")]


class TestStripGroups:
    def test_removes_the_field_from_a_copy(self):
        profile = {"basics": {"name": "X"}, "experience": [job("A", employer_group="x"), "odd", job("B")]}
        stripped = strip_groups(profile)
        assert all("employer_group" not in e for e in stripped["experience"] if isinstance(e, dict))
        assert profile["experience"][0]["employer_group"] == "x"

    @pytest.mark.parametrize("profile", [None, "x", {"experience": "x"}, {}])
    def test_odd_profiles(self, profile):
        strip_groups(profile)


class TestGroupingComesBackToWhatAModelReturned:
    ORIGINAL = [
        job("Northwind Works", "Lead", "2021", None, employer_group="mine"),
        job("Harbor Light Labs", "Engineer", "2017", "2021", employer_group="mine"),
        job("Fernhill", "Junior", "2015", "2017"),
        job("Fernhill", "Intern", "2014", "2015"),
    ]

    def regroup(self, returned):
        return group_indexes(with_groups_from(returned, self.ORIGINAL))

    def test_reworded_and_reordered_entries_keep_their_grouping(self):
        returned = [
            job("Fernhill", "Junior Developer", "2015", "2017"),
            job("Harbor Light Labs", "Engineer", "2017", "2021"),
            job("Northwind Works", "Lead", "2021", None),
            job("Fernhill", "Intern", "2014", "2015"),
        ]
        assert sorted(map(sorted, self.regroup(returned))) == [[0, 3], [1, 2]]

    def test_dropped_positions_leave_the_rest_grouped(self):
        returned = [job("Harbor Light Labs", "Engineer", "2017", "2021"), job("Northwind Works", "Lead", "2021")]
        assert [sorted(g) for g in self.regroup(returned)] == [[0, 1]]

    def test_a_reworded_company_name_still_matches(self):
        returned = [job("Fernhill Inc.", "Intern", "2014", "2015"), job("FERNHILL", "Junior", "2015", "2017")]
        assert [sorted(g) for g in self.regroup(returned)] == [[0, 1]]

    def test_an_entry_that_matches_nothing_is_left_to_the_automatic_rule(self):
        returned = [job("Brand New Co", "A"), job("brand new co.", "B"), job("Northwind Works", "Lead", "2021")]
        assert sorted(map(sorted, self.regroup(returned))) == [[0, 1], [2]]

    def test_two_returned_entries_for_one_original_are_both_grouped_with_it(self):
        returned = [job("Northwind Works", "Lead", "2021"), job("Northwind Works", "Lead", "2021")]
        assert [sorted(g) for g in self.regroup(returned)] == [[0, 1]]

    def test_the_model_cannot_set_the_field_itself(self):
        returned = [job("Brand New", employer_group="evil"), job("Other", employer_group="evil")]
        assert len(self.regroup(returned)) == 2

    def test_the_input_is_not_changed(self):
        returned = [job("Fernhill", "Intern", "2014", "2015")]
        with_groups_from(returned, self.ORIGINAL)
        assert "employer_group" not in returned[0]


class TestPlaceholderNames:
    NAMES = ["Confidential", "CONFIDENTIAL", "Undisclosed", "unknown", "Various", "None", "N/A", "n/a", "NA",
             "TBD", "Not specified", "not disclosed"]

    @pytest.mark.parametrize("name", NAMES)
    def test_never_grouped_by_the_rule(self, name):
        assert group_indexes([job(name, "A"), job(name, "B")]) == [[0], [1]]

    def test_grouped_by_hand_all_the_same(self):
        pair = [job("Confidential", "A", employer_group="g"), job("Confidential", "B", employer_group="g")]
        assert group_indexes(pair) == [[0, 1]]

    def test_a_real_name_that_contains_one_is_grouped(self):
        assert group_indexes([job("Various Artists"), job("various artists inc")]) == [[0, 1]]

    def test_positions_set_apart_stay_apart_and_hand_made_groups_hold_when_a_model_returns_them(self):
        original = [
            job("Confidential", "Analyst", "2018", employer_group="mine"),
            job("Confidential", "Manager", "2020", employer_group="mine"),
            job("Confidential", "Intern", "2012"),
            job("Confidential", "Clerk", "2009"),
        ]
        returned = [
            job("Confidential", "Clerk", "2009"),
            job("Confidential", "Manager", "2020"),
            job("Confidential", "Intern", "2012"),
            job("Confidential", "Analyst", "2018"),
        ]
        groups = group_indexes(with_groups_from(returned, original))
        assert sorted(map(sorted, groups)) == [[0], [1, 3], [2]]


def test_module_exposes_the_field_name():
    assert employers.GROUP_FIELD == "employer_group"


class TestStoredGroupsFrom:
    """Only a value that was stored comes back; nothing is made up here or taken from the model."""

    def test_an_entry_gets_back_the_group_stored_on_its_original(self):
        original = [
            {"company": "Northwind", "title": "Lead", "start_date": "2021", "employer_group": "mine"},
            {"company": "Fernhill", "title": "Junior", "start_date": "2015"},
        ]
        returned = [
            {"company": "Fernhill", "title": "Junior", "start_date": "2015", "description": "x"},
            {"company": "Northwind", "title": "Lead", "start_date": "2021", "employer_group": "model made this"},
        ]
        out = employers.stored_groups_from(returned, original)
        assert out[0] == {"company": "Fernhill", "title": "Junior", "start_date": "2015", "description": "x"}
        assert out[1]["employer_group"] == "mine"

    def test_an_original_with_no_group_gives_none(self):
        original = [{"company": "Northwind", "title": "Lead"}]
        out = employers.stored_groups_from([{"company": "Northwind", "title": "Lead"}], original)
        assert "employer_group" not in out[0]

    def test_each_original_is_used_once(self):
        original = [{"company": "Northwind", "title": "Lead", "employer_group": "g"}]
        returned = [{"company": "Northwind", "title": "Lead"}, {"company": "Northwind", "title": "Lead"}]
        out = employers.stored_groups_from(returned, original)
        # The second is a new position at a company whose stored position carries one group.
        assert [e.get("employer_group") for e in out] == ["g", "g"]

    def test_a_renamed_company_takes_the_group_of_the_original_at_its_place(self):
        original = [
            {"company": "Northwind", "title": "Lead", "employer_group": "g"},
            {"company": "Fernhill", "title": "Junior"},
        ]
        original[0]["start_date"] = "2021-03"
        returned = [
            {"company": "Northwind Holdings", "title": "Lead", "start_date": "March 2021"},
            {"company": "Fernhill", "title": "Junior"},
        ]
        assert employers.stored_groups_from(returned, original)[0]["employer_group"] == "g"

    def _two_grouped(self):
        return [
            {"company": "Harbor Light", "title": "Consultant", "start_date": "2019-07", "employer_group": "a"},
            {"company": "Contoso Ltd", "title": "Advisor", "start_date": "2016", "employer_group": "b"},
        ]

    def test_a_different_position_put_in_the_place_of_another_stands_alone(self):
        returned = [
            {"company": "Newco", "title": "Director", "start_date": "2026-01"},
            {"company": "Contoso Ltd", "title": "Advisor", "start_date": "2016"},
        ]
        out = employers.stored_groups_from(returned, self._two_grouped())
        assert [e.get("employer_group") for e in out] == [None, "b"]

    def test_the_same_title_with_another_start_stands_alone(self):
        returned = [
            {"company": "Newco", "title": "Consultant", "start_date": "2026-01"},
            {"company": "Contoso Ltd", "title": "Advisor", "start_date": "2016"},
        ]
        assert "employer_group" not in employers.stored_groups_from(returned, self._two_grouped())[0]

    def test_a_shared_word_in_the_company_name_is_not_enough(self):
        original = [{"company": "Harbor Light Group", "title": "Consultant", "start_date": "2019", "employer_group": "a"}]
        returned = [{"company": "Newco Group", "title": "Director", "start_date": "2026"}]
        assert "employer_group" not in employers.stored_groups_from(returned, original)[0]

    def test_a_rename_without_a_start_date_loses_the_group(self):
        original = [{"company": "Northwind", "title": "Lead", "employer_group": "g"}]
        returned = [{"company": "Northwind Holdings", "title": "Lead"}]
        assert "employer_group" not in employers.stored_groups_from(returned, original)[0]

    def test_with_no_stored_list_the_model_gives_no_group(self):
        returned = [{"company": "A", "title": "B", "employer_group": "made up"}, {"company": "C"}]
        out = employers.stored_groups_from(returned, None)
        assert all("employer_group" not in e for e in out)
        assert returned[0]["employer_group"] == "made up"

    def test_not_at_a_place_whose_original_matched_something_else(self):
        original = [
            {"company": "Northwind", "title": "Lead", "employer_group": "g"},
            {"company": "Fernhill", "title": "Junior"},
        ]
        returned = [{"company": "Fernhill", "title": "Junior"}, {"company": "Brandnew", "title": "Other"}]
        out = employers.stored_groups_from(returned, original)
        assert "employer_group" not in out[0] and "employer_group" not in out[1]

    def test_lists_of_other_lengths_do_not_match_by_place(self):
        original = [{"company": "Northwind", "title": "Lead", "employer_group": "g"}]
        returned = [{"company": "Renamed", "title": "Lead"}, {"company": "Other"}]
        assert all("employer_group" not in e for e in employers.stored_groups_from(returned, original))

    def test_input_is_not_changed_and_odd_input_comes_back(self):
        original = [{"company": "A", "title": "B", "employer_group": "g"}]
        returned = [{"company": "A", "title": "B"}]
        employers.stored_groups_from(returned, original)
        assert returned == [{"company": "A", "title": "B"}]
        assert employers.stored_groups_from("x", original) == "x"
        assert employers.stored_groups_from(returned, None) == returned

    def test_a_new_first_position_does_not_take_the_original_of_an_exact_match(self):
        original = [
            {"company": "Northwind", "title": "Lead", "start_date": "2021", "employer_group": "g1"},
            {"company": "Fernhill", "title": "Junior", "start_date": "2015"},
        ]
        returned = [
            {"company": "Northwind", "title": "Director", "start_date": "2023"},
            {"company": "Northwind", "title": "Lead", "start_date": "2021"},
            {"company": "Fernhill", "title": "Junior", "start_date": "2015"},
        ]
        out = employers.stored_groups_from(returned, original)
        assert out[1]["employer_group"] == "g1"
        assert out[0]["employer_group"] == "g1"  # the company's stored positions share one group

    def test_a_new_position_between_two_hand_separated_ones_gets_no_group_and_they_keep_theirs(self):
        original = [
            {"company": "Northwind", "title": "Lead", "start_date": "2021", "employer_group": "g1"},
            {"company": "Northwind", "title": "Engineer", "start_date": "2017", "employer_group": "g2"},
        ]
        returned = [
            {"company": "Northwind", "title": "Director", "start_date": "2023"},
            original[0] | {"employer_group": "x"},
            original[1] | {"employer_group": "y"},
        ]
        out = employers.stored_groups_from(returned, original)
        assert [e.get("employer_group") for e in out] == [None, "g1", "g2"]

    def test_reordered_entries_keep_their_own_groups(self):
        original = [
            {"company": "A", "title": "One", "start_date": "2020", "employer_group": "ga"},
            {"company": "B", "title": "Two", "start_date": "2018", "employer_group": "gb"},
            {"company": "C", "title": "Three", "start_date": "2016"},
        ]
        returned = [original[2], original[1], original[0]]
        out = employers.stored_groups_from(returned, original)
        assert [e.get("employer_group") for e in out] == [None, "gb", "ga"]
