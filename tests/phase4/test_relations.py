import unittest

import sympy as sp

from backend.parser import MathError, Relation, parse, parse_problem
from backend.relations import solve_problem


class EquationTests(unittest.TestCase):
    def test_exact_finite_roots_and_substitution(self):
        x = sp.Symbol("x", real=True)
        for source, expected, left, right in (
            ("3-2x=0", [sp.Rational(3, 2)], 3 - 2*x, 0),
            ("0.3x=0.1", [sp.Rational(1, 3)], sp.Rational(3, 10)*x, sp.Rational(1, 10)),
            ("x^2-5x+6=0", [sp.Integer(2), sp.Integer(3)], x**2 - 5*x + 6, 0),
            ("(x-2)^2=0", [sp.Integer(2)], (x - 2)**2, 0),
            ("x^2=2", [-sp.sqrt(2), sp.sqrt(2)], x**2, 2),
            ("sqrt(x+2)=x", [sp.Integer(2)], sp.sqrt(x + 2), x),
            (r"\frac{x^2-1}{x-1}=4", [sp.Integer(3)], (x**2 - 1)/(x - 1), 4),
        ):
            with self.subTest(source=source):
                result = solve_problem(source)
                self.assertEqual(result["kind"], "solution")
                self.assertEqual(result["outcome"], "unique" if len(expected) == 1 else "multiple")
                self.assertEqual(result["values"], [[sp.sstr(root)] for root in expected])
                for root in expected:
                    residual = (left - right).subs(x, root)
                    self.assertEqual(sp.simplify(residual), 0)

    def test_no_real_solution_and_domain_holes(self):
        for source in ("x^2+1=0", "x=x+1", "(x^2-1)/(x-1)=2", "sqrt(x+2)=-2"):
            with self.subTest(source=source):
                result = solve_problem(source)
                self.assertEqual((result["outcome"], result["values"]), ("none", []))
        self.assertEqual(solve_problem("(x^2-1)/(x-1)=2")["conditions"], [r"x \neq 1"])
        self.assertEqual(solve_problem("sqrt(x+2)=x")["conditions"], [r"x + 2 \geq 0"])

    def test_identities_keep_the_original_real_domain(self):
        self.assertEqual(solve_problem("x=x")["outcome"], "all_real")
        self.assertEqual(solve_problem("x-x=0")["outcome"], "all_real")
        x = sp.Symbol("x", real=True)
        for source, expected in (
            ("x/x=1", sp.S.Reals - sp.FiniteSet(0)),
            ("sqrt(x)=sqrt(x)", sp.Interval(0, sp.oo)),
            ("sqrt(x^2)=x", sp.Interval(0, sp.oo)),
            ("x^(-1)*x=1", sp.S.Reals - sp.FiniteSet(0)),
        ):
            with self.subTest(source=source):
                result = solve_problem(source)
                self.assertEqual(result["outcome"], "interval")
                self.assertEqual(result["latex"], sp.latex(x) + r" \in " + sp.latex(expected))


class InequalityTests(unittest.TestCase):
    def test_intervals_and_inclusion_of_boundaries(self):
        x = sp.Symbol("x", real=True)
        for source, expected in (
            ("2x+3>7", sp.Interval.open(2, sp.oo)),
            ("-2x+3≥7", sp.Interval(-sp.oo, -2)),
            (r"x^{2}-4 \leq 0", sp.Interval(-2, 2)),
            ("x²-4<0", sp.Interval.open(-2, 2)),
            ("x^2-4>=0", sp.Union(sp.Interval(-sp.oo, -2), sp.Interval(2, sp.oo))),
            ("x^2-2!=0", sp.S.Reals - sp.FiniteSet(-sp.sqrt(2), sp.sqrt(2))),
            ("1/(x-1)>0", sp.Interval.open(1, sp.oo)),
            ("(x^2-1)/(x-1)>=0", sp.Interval(-1, sp.oo) - sp.FiniteSet(1)),
            ("1/(x^2-1)<0", sp.Interval.open(-1, 1)),
            ("x^2<=0", sp.FiniteSet(0)),
            ("x^2>=0", sp.S.Reals),
        ):
            with self.subTest(source=source):
                result = solve_problem(source)
                self.assertEqual(result["latex"], sp.latex(x) + r" \in " + sp.latex(expected))
        self.assertEqual(solve_problem("x^2>=0")["outcome"], "all_real")
        self.assertEqual(solve_problem("x^2<0")["outcome"], "none")
        self.assertEqual(solve_problem("x^2<=0")["values"], [["0"]])
        self.assertEqual(solve_problem("1/(x-1)>0")["conditions"], [r"x \neq 1"])


class SystemTests(unittest.TestCase):
    def test_unique_system_solution_checks_both_rows(self):
        source = "x+y=5\nx-y=1"
        result = solve_problem(source)
        self.assertEqual(result["outcome"], "unique")
        self.assertEqual(result["variables"], ["x", "y"])
        self.assertEqual(result["values"], [["3", "2"]])
        x, y = map(int, result["values"][0])
        self.assertEqual((x + y, x - y), (5, 1))
        exact = solve_problem(r"\begin{cases}2x+y&=1\\x-y&=0\end{cases}")
        self.assertEqual(exact["values"], [["1/3", "1/3"]])
        self.assertEqual(solve_problem("{x+y=5；x-y=1}")["values"], [["3", "2"]])
        grouped = solve_problem(r"\left\{\begin{aligned}x+y\;&=5\\x-y&=\;1\end{aligned}\right.")
        self.assertEqual(grouped["values"], [["3", "2"]])
        self.assertEqual(solve_problem("{x}=1; y={2}")["values"], [["1", "2"]])

    def test_inconsistent_system_and_excluded_solution(self):
        self.assertEqual(solve_problem("x+y=2;2x+2y=5")["outcome"], "none")
        result = solve_problem("x*(x-1)/(x-1)=1;y=2")
        self.assertEqual(result["outcome"], "none")
        self.assertEqual(result["conditions"], [r"x \neq 1"])

    def test_parameter_solution_and_domain(self):
        basic = solve_problem("x+y=2;2x+2y=4")
        self.assertEqual(basic["outcome"], "infinite")
        self.assertIn(r"y \in \mathbb{R}", basic["latex"])
        domain = solve_problem("(x+y)*(x-1)/(x-1)=2;2x+2y=4")
        self.assertEqual(domain["outcome"], "infinite")
        self.assertIn(r"y \in " + sp.latex(sp.S.Reals - sp.FiniteSet(1)), domain["latex"])
        self.assertEqual(domain["conditions"], [r"x \neq 1"])
        self.assertEqual(solve_problem("x=x;y=y")["outcome"], "infinite")


class GrammarTests(unittest.TestCase):
    def test_relation_ast_and_calculation_mode_are_separate(self):
        tree, = parse_problem(r"$x^2\geqslant 4$")
        self.assertIsInstance(tree, Relation)
        self.assertEqual(tree.op, ">=")
        with self.assertRaises(MathError) as caught:
            parse("x=1")
        self.assertEqual(caught.exception.code, "UNSUPPORTED")

    def test_rejects_out_of_scope_or_incomplete_relations(self):
        for source, code in (
            ("x^3=2", "UNSUPPORTED"), ("x^3>2", "UNSUPPORTED"),
            ("x+y=2", "UNSUPPORTED"), ("x*y=2;x-y=1", "UNSUPPORTED"),
            ("x>1;y<2", "UNSUPPORTED"), ("x=1;y=2;z=3", "UNSUPPORTED"),
            ("abs(x)=2", "UNSUPPORTED"), ("x=1=2", "INVALID"), ("0<x<2", "INVALID"),
            ("x=", "INVALID"), ("sin(x)=0", "UNSUPPORTED"), ("x/0=2", "UNDEFINED"),
            ("x^31=0", "LIMIT"), ("x+" * 260 + "x=1", "LIMIT"), ("(x" + "+x"*95 + ")=0", "LIMIT"),
        ):
            with self.subTest(source=source), self.assertRaises(MathError) as caught:
                solve_problem(source)
            self.assertEqual(caught.exception.code, code)
