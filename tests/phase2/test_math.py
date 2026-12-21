import unittest

from backend.engine import solve
from backend.parser import Binary, Literal, MathError, Unary, Variable, parse


class ExactMathTests(unittest.TestCase):
    def assert_cases(self, cases):
        for formula, text in cases:
            with self.subTest(formula=formula):
                self.assertEqual(solve(formula)["text"], text)

    def test_arithmetic(self):
        self.assert_cases([
            ("23+45=", "68"), ("25×16=", "400"), ("2+3×4=", "14"), ("(2+3)*4", "20"),
            ("(-2)^2=", "4"), ("-2^2", "-4"), ("2^3^2", "512"), ("0.1+0.2=", "3/10"),
            (".5+2.", "5/2"), (" １２÷４ ", "3"), ("2(3+4)", "14"),
        ])

    def test_fractions(self):
        self.assert_cases([
            ("1/2+1/3=", "5/6"), (r"\frac{1}{1+\frac{1}{2}}", "2/3"),
            (r"\dfrac{-3}{4}\cdot \tfrac{2}{9}", "-1/6"), ("2^(-3)", "1/8"),
            ("2/3/4", "1/6"), ("(1/2)x", "x/2"), ("1/(2x)", "1/(2*x)"),
            ("3/(2/5)", "15/2"),
        ])

    def test_radicals(self):
        self.assert_cases([
            ("√72=", "6*sqrt(2)"), (r"\sqrt{8}+\sqrt{18}", "5*sqrt(2)"),
            ("sqrt(1/8)", "sqrt(2)/4"), ("√(x²)=", "Abs(x)"), ("sqrt((-3)^2)", "3"),
            (r"2\sqrt{3}\sqrt{12}", "12"), ("sqrt(0)", "0"),
        ])

    def test_algebra(self):
        self.assert_cases([
            ("2x+3x=", "5*x"), ("(x+1)^2=", "x**2 + 2*x + 1"),
            ("(x²−1)/(x−1)=", "x + 1"), ("(x+y)(x-y)", "x**2 - y**2"),
            ("xy+2xy", "3*x*y"), (r"\frac{2x^2}{4x}", "x/2"), ("x⁻²", "x**(-2)"),
            (r"\left|x\right|", "Abs(x)"), (r"\(\displaystyle \frac{x+1}{2}\)", "x/2 + 1/2"),
        ])

    def test_trigonometry_logarithms_and_exact_constants(self):
        self.assert_cases([
            (r"\sin\frac{\pi}{6}=", "1/2"), (r"2cos\frac{\pi}{3}", "1"),
            (r"\cos{60}^{\circ}", "1/2"), ("tan(45°)", "1"), ("sin(-π/6)", "-1/2"),
            ("2π+pi=", "3*pi"), ("e=", "E"), (r"\ln{\mathrm{e}}", "1"), ("ln(e²)=", "2"),
            ("lg(100)", "2"), (r"\log_{2}\left(8\right)", "3"), ("log₂(8)", "3"),
            (r"\log_2 8", "3"), ("log_{1/2}(8)", "-3"),
        ])
        exact = solve("sin(π/6)")
        self.assertNotIn("approximation", exact)
        self.assertEqual(solve("ln(2)")["approximation"]["latex"], r"\approx 0.6931471806")
        self.assertEqual(solve("sin(1)")["approximation"]["latex"], r"\approx 0.8414709848")

    def test_source_domain_is_retained(self):
        pairs = [
            ("(x^2-1)/(x-1)", [r"x \neq 1"]), ("x/x", [r"x \neq 0"]),
            ("sqrt(x)-sqrt(x)", [r"x \geq 0"]), ("sqrt(x^2)", []),
            ("x^0", [r"x \neq 0"]), ("0/(x+2)", [r"x \neq -2"]),
            ("sqrt(x-1)/(x-2)", [r"x - 1 \geq 0", r"x \neq 2"]),
            ("ln(x)-ln(x)", ["x > 0"]), ("log_{x}(y)", ["x > 0", r"x \neq 1", "y > 0"]),
        ]
        for formula, conditions in pairs:
            with self.subTest(formula=formula):
                self.assertEqual(solve(formula)["conditions"], conditions)

    def test_undefined_values(self):
        for formula in ("1/0", "1/(x-x)", "0^0", "0^(-2)", "sqrt(-1)", r"\sqrt{-x^2-1}",
                        "1/((x+1)^2-x^2-2x-1)", "tan(π/2)", "tan(270°)", "ln(0)", "lg(-1)",
                        "log₁(8)", "log_{-2}(8)"):
            with self.subTest(formula=formula), self.assertRaises(MathError) as caught:
                solve(formula)
            self.assertEqual(caught.exception.code, "UNDEFINED")


class GrammarTests(unittest.TestCase):
    def test_whitelist_ast_and_precedence(self):
        self.assertEqual(parse("-2x^2"), Binary("*", Unary("-", Literal(2, 1)),
                                               Binary("^", Variable("x"), Literal(2, 1))))
        self.assertEqual(parse(r"\frac{1}{2x}"),
                         Binary("/", Literal(1, 1), Binary("*", Literal(2, 1), Variable("x"))))

    def test_rejects_non_v1_or_non_math(self):
        for formula in ("y=x+1", "x<2", "x=2=", "asin(1)", "sqrt[3]{2}", "2^(1/2)", "x^y",
                        "formula('x')", "x[1]", "x.__class__", r"\input{note}", r"\text{hello}"):
            with self.subTest(formula=formula), self.assertRaises(MathError) as caught:
                solve(formula)
            self.assertEqual(caught.exception.code, "UNSUPPORTED")

    def test_rejects_incomplete_or_ambiguous_input(self):
        for formula in ("", "=", "12+", "2..3", "(x+1", r"\frac{1}", r"\sqrt", "1/2x", "2 3", "x2", "√x",
                        "log(8)", "log_(8)", "sin()", "sin π/6"):
            with self.subTest(formula=formula), self.assertRaises(MathError) as caught:
                solve(formula)
            self.assertEqual(caught.exception.code, "INVALID")

    def test_resource_limits(self):
        for formula in (" " * 513, "1" * 19, "-" * 25 + "1", "+".join("1" for _ in range(60)),
                        "2^17", "(x+y+z+1)^16", "sqrt(999999999999999999)", "((999999999999999999)^16)^16"):
            with self.subTest(formula=formula), self.assertRaises(MathError) as caught:
                solve(formula)
            self.assertEqual(caught.exception.code, "LIMIT")
