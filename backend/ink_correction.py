"""Rank bounded, local OCR alternatives before evaluating any mathematics."""

from collections import Counter
from dataclasses import dataclass
from itertools import combinations
import re

from .parser import (
    Binary, FORMAT, FUNCTIONS, GLYPHS, MathError, MissingLogBase, TOKEN, Unary, VARIABLES, Variable,
    function_definition, math_text, parse, parse_problem,
)

MAX_EDITS = 2
MAX_SITES = 12
MAX_CANDIDATES = 32
MAX_CHOICES = 3
MIN_MARGIN = 6

# Only glyphs with a known digit lookalike can become digits. In particular,
# supported variables, e, pi and letters inside words/TeX commands are protected.
DIGITS = {"l": "1", "L": "1", "I": "1", "i": "1", "s": "5", "S": "5",
          "o": "0", "O": "0", "g": "9", "B": "8"}
PREFERENCE = {"x": 8, "y": 8, "a": 5, "b": 5, "c": 5, "m": 3, "n": 3, "z": 1}
STYLED = re.compile(
    r"\\(?:mathrm|mathsf|mathit|mathbf|mathtt|mathcal|operatorname)[ \t]*"
    r"\{[ \t]*((?:[a-zA-Z0-9][ \t]*){1,3})\}"
)
FUNCTION = re.compile(
    r"(?<![a-zA-Z\\])(?:[s5][ \t]*[i1][ \t]*n|[c(][ \t]*[o0][ \t]*[s5]|t[ \t]*a[ \t]*n|"
    r"[l1][ \t]*(?:[o0][ \t]*[g9]|[g9n]))(?=[ \t]*(?:[({_₀-₉π0-9.]|\\|[a-z]\b))", re.I | re.ASCII,
)
OCR_GLYPHS = {**GLYPHS, ord("×"): "×"}
LETTERS = str.maketrans("509(", "sogc")
GLYPH = re.compile(r"\\[a-zA-Z]+|[a-zA-Zℓ×]")
TRIG_N = re.compile(r"(?:sin|cos|tan)\s*(?:\\left\s*)?\(\s*(n)(?=\s*/\s*\d)")


@dataclass(frozen=True)
class Edit:
    start: int
    end: int
    replacement: str
    weight: int
    cost: int = 1


def _function_edits(text):
    for match in FUNCTION.finditer(text):
        word = "".join(match[0].split())
        if word.isdigit():
            continue
        name = word.lower().translate(LETTERS)
        name = name.replace("1", "i" if name.startswith("s") else "l")
        if name not in FUNCTIONS:
            continue
        # Don't steal a digit from the legitimate coefficient in e.g. 11n(x).
        if name == "ln" and word[0] == "1" and match.start() and text[match.start()-1] in "0123456789.":
            continue
        # A word boundary is required before a bare variable argument.
        suffix = " " if text[match.end():match.end()+1] in VARIABLES else ""
        if match[0] == name and not suffix:
            continue
        cost = max(1, sum(a != b for a, b in zip(word.lower(), name)))
        yield Edit(*match.span(), name + suffix, 50, cost)


def _edits(text, action):
    functions = list(_function_edits(text))
    yield from functions
    protected = {i for edit in functions for i in range(edit.start, edit.end)}
    missing_open = text.count(")") > text.count("(")
    for match in GLYPH.finditer(text):
        glyph = match[0]
        start, end = match.span()
        if start in protected:
            continue
        left, right = text[:start].rstrip(" \t"), text[end:].lstrip(" \t")
        before, after = left[-1:], right[:1]
        if glyph in ("×", r"\times"):
            if not left or before in "(=+*/-\n;" or not right or after in ")=<>^\n;":
                yield Edit(start, end, "x", 35)
            elif before.isdigit() and after in "+-" and (action in ("plot", "solve") or "x" in text):
                # Signed multiplication is also valid. Prefer a variable only
                # with evidence from the same expression or a related row.
                weight = 22 if action == "plot" else -6 if after == "-" and "x" in text else 4
                yield Edit(start, end, "x", weight)
            continue
        if glyph.startswith("\\"):
            continue
        if glyph == "c" and missing_open and after and after not in ")=\n;":
            yield Edit(start, end, "(", 25)
        if start and text[start-1].isascii() and text[start-1].isalpha():
            continue
        if end < len(text) and text[end].isascii() and text[end].isalpha():
            if glyph in ("l", "L", "I") and re.match(r"[xy]\b", right):
                yield Edit(start, end, "1", 25)
            continue
        if glyph in ("x", "X") and before.isdigit() and after.isdigit():
            yield Edit(start, end, "*", 40 if action not in ("solve", "plot") else 12)
            yield Edit(start, end, "*x*", 15)
        elif glyph in ("X", "Y", "B") or (glyph.isupper() and glyph.lower() in VARIABLES and glyph.lower() in text):
            yield Edit(start, end, glyph.lower(), 15 if glyph in DIGITS else 25)
        elif glyph in ("b", "z") and before.isdigit() and after.isdigit():
            yield Edit(start, end, "6" if glyph == "b" else "2", 25)
            yield Edit(start, end, "*" + glyph + "*", 15)
        if glyph in DIGITS and glyph not in VARIABLES:
            # Lone operands (l+2), digit runs and decimals (l23, 3.l4).
            if not after or after in "+-*/×^=<>≤≥≠)}.;\n0123456789⁰¹²³⁴⁵⁶⁷⁸⁹" or right.startswith(
                    (r"\times", r"\cdot", r"\div", r"\le", r"\ge")):
                yield Edit(start, end, DIGITS[glyph], 30)
    for match in TRIG_N.finditer(text):
        # This is only a suggestion. n is a legitimate argument.
        yield Edit(*match.span(1), "π", 0)


def _variables(expr):
    if isinstance(expr, Variable):
        yield expr.name
    if isinstance(expr, Unary):
        yield from _variables(expr.operand)
    if isinstance(expr, Binary):
        yield from _variables(expr.left)
        yield from _variables(expr.right)


def _context(text, action, require_equals):
    """Use syntax and the task's variables only, never the resulting value."""
    if action == "plot":
        definition = function_definition(text)
        if not definition:
            return None
        rows = parse_problem("y=" + definition[1])
        if len(rows) != 1:
            return None
        return [Counter(_variables(rows[0].right))]
    if action == "solve":
        return [Counter(_variables(row.left)) + Counter(_variables(row.right)) for row in parse_problem(text)]
    return [Counter(_variables(parse(text, require_equals)))]


def _score(rows, action, edits):
    counts = sum(rows, Counter())
    score = sum(edit.weight - 10 * edit.cost for edit in edits) if edits else 10
    if action == "plot" and counts.keys() <= {"x"}:
        score += 25
    if action == "solve" and len(counts) == len(rows):
        score += 25
    if len(rows) == 2:
        score += 20 * len(rows[0] & rows[1])
    for edit in edits:
        name = edit.replacement.strip("*")
        if name in PREFERENCE:
            score += PREFERENCE[name]
            if counts[name] > 1:
                score += 20
    return score


def _variants(text, edits):
    for size in range(1, MAX_EDITS + 1):
        for group in combinations(edits, size):
            if sum(edit.cost for edit in group) > MAX_EDITS:
                continue
            if size == 2 and group[0].end > group[1].start:
                continue
            candidate = text
            for edit in reversed(group):
                candidate = candidate[:edit.start] + edit.replacement + candidate[edit.end:]
            yield candidate, group


def correct_ink(latex: str, action: str, require_equals: bool = False) -> dict | None:
    """Return UI metadata only when a correction or a real choice exists."""
    # Keep × distinct from explicit * for variable disambiguation.
    text = math_text(latex, glyphs=OCR_GLYPHS)
    text = TOKEN.sub(lambda match: " " if match[0] in FORMAT else match[0], text)
    text = re.sub(r"\\ell(?![a-zA-Z])|ℓ", "l", text)
    text = STYLED.sub(lambda match: "".join(match[1].split()), text)
    edits = sorted(_edits(text, action), key=lambda edit: edit.start)
    if len(edits) > MAX_SITES or (not edits and text == latex):
        return None
    scores = {}
    incomplete_logs = set()

    def consider(candidate, group):
        try:
            rows = _context(candidate, action, require_equals)
        except MissingLogBase:
            if len(group) == 1 and group[0].replacement.strip() == "log":
                incomplete_logs.add(candidate)
            return
        except MathError as error:
            if error.code == "LIMIT" and candidate == latex:
                raise
            return
        if rows is not None:
            score = _score(rows, action, group)
            scores[candidate] = max(score, scores.get(candidate, score))

    consider(latex, ())
    if latex not in scores and text != latex:
        consider(text, ())
    for i, (candidate, group) in enumerate(_variants(text, edits)):
        if i >= MAX_CANDIDATES:
            return None
        consider(candidate, group)
    ranked = sorted(scores, key=scores.get, reverse=True)
    if not ranked and len(incomplete_logs) == 1:
        # Show the corrected function name and ask for its base. Never assume 10.
        return {"applied": incomplete_logs.pop(), "alternatives": []}
    if not ranked or ranked == [latex]:
        return None
    winner = ranked[0]
    if len(ranked) > 1 and scores[winner] - scores[ranked[1]] < MIN_MARGIN:
        return {"needsChoice": True, "alternatives": ranked[:MAX_CHOICES]}
    result = {"alternatives": [item for item in ranked[1:] if item != latex][:MAX_CHOICES]}
    if winner != latex:
        result["applied"] = winner
    return result
