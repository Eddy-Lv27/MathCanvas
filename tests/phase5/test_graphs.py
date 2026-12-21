import unittest
from math import pi

from backend.parser import MathError
from backend.plot import plot_function
from backend.recognition.command import classify


class PlotTests(unittest.TestCase):
    def test_exact_rule_to_numeric_coefficients(self):
        for source, coefficients in (("y=2x+1", [1, 2, 0]), ("f(x)=x^2-2", [-2, 0, 1])):
            with self.subTest(source=source):
                result = plot_function(source)
                self.assertEqual(result["graph"]["numerator"], coefficients)
                self.assertEqual(result["graph"]["denominator"], [1, 0, 0])
                self.assertEqual(result["domainLatex"], r"\mathbb{R}")

    def test_reciprocal_uses_two_disconnected_open_pieces(self):
        result = plot_function("y=1/x")
        self.assertEqual(result["conditions"], [r"x \neq 0"])
        self.assertEqual(result["graph"]["denominator"], [0, 1, 0])
        self.assertEqual(result["graph"]["pieces"], [
            {"left": None, "right": 0, "rightOpen": True, "leftOpen": True},
            {"left": 0, "right": None, "rightOpen": True, "leftOpen": True},
        ])
        self.assertEqual(result["graph"]["holes"], [])

    def test_cancelled_denominator_still_leaves_a_removable_hole(self):
        result = plot_function("y=(x^2-1)/(x-1)")
        self.assertEqual(result["graph"]["holes"], [(1, 2)])
        self.assertEqual(result["graph"]["pieces"][0]["right"], 1)
        self.assertTrue(result["graph"]["pieces"][0]["rightOpen"])

    def test_square_root_includes_the_boundary_and_handles_a_singleton(self):
        graph = plot_function("y=sqrt(x)")["graph"]
        self.assertTrue(graph["radical"])
        self.assertEqual(graph["pieces"], [
            {"left": 0, "right": None, "rightOpen": True, "leftOpen": False},
        ])
        single = plot_function("y=sqrt(-x^2)")["graph"]
        self.assertEqual(single["pieces"], [])
        self.assertEqual(single["points"], [(0, 0)])

    def test_unsupported_definitions_are_rejected(self):
        for source in ("x=1", "y=x^3", "y=2a+x", "y=1/(x^3+1)", "y=sqrt(-x^2-1)", "y=tan(x^2)"):
            with self.subTest(source=source), self.assertRaises(MathError):
                plot_function(source)

    def test_trigonometric_curves_and_exact_periodic_poles(self):
        self.assertEqual(plot_function("y=sin(x)")["graph"]["expression"], ["sin", "x"])
        self.assertEqual(plot_function("f(x)=2cos(x)+1")["text"], "f(x) = 2*cos(x) + 1")
        tangent = plot_function("g(x)=tan(x)")
        self.assertEqual(tangent["graph"]["periodicCuts"], [{"origin": pi / 2, "step": pi}])
        self.assertIn(r"\mathbb{Z}", tangent["domainLatex"])
        shifted = plot_function("y=tan(2x+π/2)")
        self.assertEqual(shifted["graph"]["periodicCuts"], [{"origin": 0, "step": pi / 2}])
        self.assertEqual(plot_function("y=tan(x)-tan(x)")["graph"]["periodicCuts"],
                         tangent["graph"]["periodicCuts"])

    def test_logarithmic_curves_keep_open_domain_boundaries(self):
        log = plot_function("y=log₂(x-1)")
        self.assertEqual(log["graph"]["pieces"], [
            {"left": 1, "right": None, "leftOpen": True, "rightOpen": True},
        ])
        self.assertEqual(log["graph"]["expression"][0], "multiply")
        separated = plot_function("y=ln(x²-1)")
        self.assertEqual(separated["graph"]["pieces"], [
            {"left": None, "right": -1, "leftOpen": True, "rightOpen": True},
            {"left": 1, "right": None, "leftOpen": True, "rightOpen": True},
        ])
        self.assertAlmostEqual(plot_function("y=ln(π-x)")["graph"]["pieces"][0]["right"], pi)


class CommandTests(unittest.TestCase):
    def test_only_exact_labels_above_the_score_threshold_are_accepted(self):
        self.assertEqual(classify(" 解 ", .9), "solve")
        self.assertEqual(classify("图", .9), "plot")
        self.assertEqual(classify("图 ： ", .9), "plot")
        self.assertEqual(classify("解:", .9), "solve")
        self.assertEqual(classify("解：", .65), "solve")
        self.assertEqual(classify("图", .67), "plot")
        for label, score in (("求解", .999), ("图像", .999), ("像", .98), ("図", .99), ("图", .649), ("图::", .99),
                             (":解", .99), ("解", float("nan"))):
            self.assertIsNone(classify(label, score))
