"""Exact real solutions within the bounded relation grammar."""

from dataclasses import dataclass

import sympy as sp
from sympy.polys.polyerrors import PolynomialError

from .engine import Evaluator, MAX_RESULT, limited, normalize_rational
from .parser import MathError, Unary, parse_problem, unsupported


COMPARISONS = {"=": sp.Eq, "!=": sp.Ne, "<": sp.Lt, ">": sp.Gt, "<=": sp.Le, ">=": sp.Ge}
MAX_CUTS = 24


@dataclass(frozen=True, slots=True)
class Comparison:
    left: sp.Expr
    op: str
    right: sp.Expr

    @property
    def difference(self):
        return self.left - self.right

    def substitute(self, values):
        return Comparison(self.left.subs(values, simultaneous=True), self.op,
                          self.right.subs(values, simultaneous=True))

    def holds(self):
        if any(value.is_real is False or value.has(sp.nan, sp.zoo, sp.oo, -sp.oo)
               for value in (self.left, self.right)):
            return False
        verdict = COMPARISONS[self.op](sp.simplify(self.difference), 0)
        if verdict is sp.S.true:
            return True
        if verdict is sp.S.false:
            return False
        unsupported("当前无法精确验证该解。")


def bounded_poly(value, symbols, degree, *, real_coefficients=False):
    try:
        poly = sp.Poly(value, *symbols)
    except PolynomialError:
        unsupported("当前支持一次、二次关系及二元一次方程组。")
    if poly.total_degree() > degree or any(
            coefficient.is_real is not True or (not real_coefficients and coefficient.is_algebraic is not True)
            for coefficient in poly.coeffs()):
        unsupported("当前支持一次、二次关系及二元一次方程组。")
    return poly


def rational_parts(value, symbol, *, real_coefficients=False):
    numerator, denominator = sp.fraction(normalize_rational(value))
    return (bounded_poly(numerator, (symbol,), 2, real_coefficients=real_coefficients),
            bounded_poly(denominator, (symbol,), 2, real_coefficients=real_coefficients))


def roots(poly, symbol):
    if poly.is_zero:
        return sp.S.Reals
    if poly.degree() == 0:
        return sp.S.EmptySet
    result = sp.solveset(poly.as_expr(), symbol, domain=sp.S.Reals)
    if result is sp.S.Reals or result is sp.S.EmptySet or isinstance(result, sp.FiniteSet):
        return result
    unsupported("当前无法给出完整的精确实数解。")


def satisfies(checks, values):
    return all(check.substitute(values).holds() for check in checks)


def intervals(symbol, boundaries, checks, *, real_coefficients=False):
    """Signs are constant between consecutive real zeros and poles of the bounded relations."""
    cuts = set()
    for comparison in boundaries:
        for part in rational_parts(comparison.difference, symbol, real_coefficients=real_coefficients):
            zeros = roots(part, symbol)
            if isinstance(zeros, sp.FiniteSet):
                cuts.update(zeros)
        if len(cuts) > MAX_CUTS:
            limited()
    ordered = [-sp.oo, *sorted(cuts), sp.oo]
    accepted = []
    for left, right in zip(ordered, ordered[1:]):
        if left == -sp.oo:
            sample = sp.S.Zero if right == sp.oo else right - 1
        else:
            sample = left + 1 if right == sp.oo else (left + right) / 2
        if satisfies(checks, {symbol: sample}):
            accepted.append(sp.Interval.open(left, right))
    accepted.extend(sp.FiniteSet(point) for point in cuts if satisfies(checks, {symbol: point}))
    result = sp.Union(*accepted)
    return sp.S.Reals if result == sp.Interval.open(-sp.oo, sp.oo) else result


def univariate(tree, comparison, restrictions, evaluator, symbol):
    checks = [*restrictions, comparison]
    if comparison.op != "=":
        return intervals(symbol, checks, checks)

    difference = comparison.difference
    boundaries = restrictions
    if not difference.is_rational_function(symbol):
        # An isolated square root can be squared when the other side is nonnegative.
        for node, other in ((tree.left, comparison.right), (tree.right, comparison.left)):
            if isinstance(node, Unary) and node.op == "sqrt" and other.is_rational_function(symbol):
                radicand = evaluator.evaluate(node.operand).expression
                difference = radicand - other**2
                boundaries = [*restrictions, Comparison(other, ">=", sp.S.Zero)]
                break
    numerator, _ = rational_parts(difference, symbol)
    candidates = roots(numerator, symbol)
    if candidates is sp.S.Reals:
        # Zero numerator gives an identity on its original domain. Squaring adds a sign restriction.
        return intervals(symbol, boundaries, [*boundaries, comparison])
    return sp.FiniteSet(*(root for root in candidates if satisfies(checks, {symbol: root})))


def linear_system(comparisons, restrictions, symbols):
    expressions = []
    for comparison in comparisons:
        linear = normalize_rational(comparison.difference)
        expressions.append(bounded_poly(linear, symbols, 1).as_expr())
    solution = sp.linsolve(expressions, symbols)
    if solution is sp.S.EmptySet:
        return solution, None
    values, = solution
    assignment = dict(zip(symbols, values))
    free = sorted(values.free_symbols, key=str)
    if not free:
        if satisfies([*restrictions, *comparisons], assignment):
            return solution, None
        return sp.S.EmptySet, None

    for comparison in comparisons:
        residual = sp.simplify(comparison.substitute(assignment).difference)
        if residual.is_zero is not True:
            raise MathError("UNSUPPORTED", "无法精确验证方程组的参数解。")
    if not restrictions:
        return solution, (free, sp.S.Reals)
    if len(free) != 1:
        unsupported("当前无法表示带多变量定义域限制的参数解。")
    reduced = [restriction.substitute(assignment) for restriction in restrictions]
    domain = intervals(free[0], reduced, reduced)
    if domain is sp.S.EmptySet:
        return domain, None
    if isinstance(domain, sp.FiniteSet):
        return sp.FiniteSet(*(values.subs(free[0], point) for point in domain)), None
    return solution, (free, domain)


def format_solution(symbols, solution, parameters, conditions):
    latex = sp.latex(solution)
    text = sp.sstr(solution)
    values = []
    if solution is sp.S.EmptySet:
        outcome = "none"
        text = "无实数解"
    elif len(symbols) == 1:
        symbol, = symbols
        latex = sp.latex(symbol) + r" \in " + latex
        text = str(symbol) + " ∈ " + text
        if isinstance(solution, sp.FiniteSet):
            values = [[sp.sstr(value)] for value in sorted(solution)]
            outcome = "unique" if len(values) == 1 else "multiple"
        else:
            outcome = "all_real" if solution is sp.S.Reals else "interval"
    else:
        variables = sp.Tuple(*symbols)
        latex = sp.latex(variables) + r" \in " + latex
        text = sp.sstr(variables) + " ∈ " + text
        if parameters is None:
            values = [[sp.sstr(value) for value in row] for row in solution]
            outcome = "unique" if len(values) == 1 else "multiple"
        else:
            free, domain = parameters
            parameter = free[0] if len(free) == 1 else sp.Tuple(*free)
            space = sp.latex(domain) if len(free) == 1 else r"\mathbb{R}^{2}"
            latex += r",\quad " + sp.latex(parameter) + r" \in " + space
            text += ", " + sp.sstr(parameter) + " ∈ " + (sp.sstr(domain) if len(free) == 1 else "ℝ²")
            outcome = "infinite"
    if max(len(latex), len(text)) + sum(map(len, conditions)) > MAX_RESULT:
        limited()
    return {"kind": "solution", "outcome": outcome, "variables": [str(symbol) for symbol in symbols],
            "values": values, "latex": latex, "text": text, "conditions": conditions, "warnings": []}


def solve_problem(text):
    trees = parse_problem(text)
    evaluator = Evaluator()
    comparisons = [Comparison(evaluator.evaluate(tree.left).expression, tree.op,
                              evaluator.evaluate(tree.right).expression) for tree in trees]
    symbols = sorted(evaluator.symbols, key=str)
    source_conditions = sorted(evaluator.conditions, key=sp.default_sort_key)
    restrictions = [Comparison(condition.lhs, condition.rel_op, condition.rhs) for condition in source_conditions]
    parameters = None
    if len(trees) == 1 and len(symbols) == 1:
        solution = univariate(trees[0], comparisons[0], restrictions, evaluator, symbols[0])
    elif len(trees) == 2 and len(symbols) == 2:
        solution, parameters = linear_system(comparisons, restrictions, symbols)
    else:
        unsupported("单式需要一个未知数，线性方程组需要两个未知数。")
    return format_solution(symbols, solution, parameters, sorted(sp.latex(item) for item in source_conditions))
