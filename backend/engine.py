"""Translate the whitelist AST to exact SymPy objects and track the source domain."""

from dataclasses import dataclass
from math import comb

import sympy as sp

from .parser import Binary, Constant, Expression, Literal, MathError, Unary, Variable, parse

MAX_EXPONENT = 16
MAX_TERMS = 128
MAX_DEGREE = 24
MAX_BITS = 512
MAX_RADICAL_BITS = 48
MAX_RESULT = 4096
EXACT_CONSTANTS = {"pi": sp.pi, "e": sp.E}
TRIG_FUNCTIONS = {"sin": sp.sin, "cos": sp.cos, "tan": sp.tan}


def limited():
    raise MathError("LIMIT", "表达式或计算结果超出复杂度上限。")


@dataclass(frozen=True, slots=True)
class PolynomialBound:
    terms: int = 1
    degree: int = 0

    def __post_init__(self):
        if self.terms > MAX_TERMS or self.degree > MAX_DEGREE:
            limited()

    def __add__(self, other):
        return PolynomialBound(self.terms + other.terms, max(self.degree, other.degree))

    def __mul__(self, other):
        return PolynomialBound(self.terms * other.terms, self.degree + other.degree)

    def power(self, exponent: int):
        return PolynomialBound(comb(self.terms + exponent - 1, exponent), self.degree * exponent)


UNIT = PolynomialBound()


@dataclass(frozen=True, slots=True)
class Quantity:
    expression: sp.Expr
    numerator: PolynomialBound = UNIT
    denominator: PolynomialBound = UNIT

    def __post_init__(self):
        if self.expression.has(sp.zoo, sp.oo, -sp.oo, sp.nan, sp.I):
            raise MathError("UNDEFINED", "该表达式在实数范围内无定义。")
        for number in self.expression.atoms(sp.Rational):
            if max(abs(int(number.p)).bit_length(), int(number.q).bit_length()) > MAX_BITS:
                limited()


def normalize_rational(value: sp.Expr) -> sp.Expr:
    variables = value.free_symbols
    if variables and value.is_rational_function(*variables):
        return sp.cancel(value)
    return value


class Evaluator:
    def __init__(self):
        self.conditions: set[sp.Rel] = set()
        self.symbols: set[sp.Symbol] = set()

    def nonzero(self, value: sp.Expr, message="分母或取负幂的底数不能为零，零的零次幂也未定义。") -> sp.Expr:
        if value.is_zero is None:
            value = normalize_rational(value)
        if value.is_zero is True:
            raise MathError("UNDEFINED", message)
        if value.is_zero is not False:
            constant, remainder = value.as_coeff_Add()
            coefficient, symbol = remainder.as_coeff_Mul()
            condition = (sp.Ne(symbol, -constant / coefficient, evaluate=False)
                         if symbol.is_Symbol and coefficient.is_Rational else sp.Ne(value, 0, evaluate=False))
            self.conditions.add(condition)
        return value

    def positive(self, value: sp.Expr, message: str):
        if value.is_positive is False:
            raise MathError("UNDEFINED", message)
        if value.is_positive is not True:
            self.conditions.add(sp.Gt(value, 0, evaluate=False))

    def evaluate(self, node: Expression) -> Quantity:
        if isinstance(node, Literal):
            return Quantity(sp.Rational(node.numerator, node.denominator))
        if isinstance(node, Constant):
            return Quantity(EXACT_CONSTANTS[node.name])
        if isinstance(node, Variable):
            symbol = sp.Symbol(node.name, real=True)
            self.symbols.add(symbol)
            return Quantity(symbol, PolynomialBound(1, 1))
        if isinstance(node, Unary):
            return self.unary(node)
        return self.binary(node)

    def unary(self, node: Unary) -> Quantity:
        operand = self.evaluate(node.operand)
        value = operand.expression
        if node.op == "+":
            return operand
        if node.op == "-":
            return Quantity(-value, operand.numerator, operand.denominator)
        if node.op == "abs":
            return Quantity(sp.Abs(value), operand.numerator, operand.denominator)
        if node.op == "degrees":
            return Quantity(value * sp.pi / 180, operand.numerator, operand.denominator)
        if node.op in TRIG_FUNCTIONS:
            if node.op == "tan":
                self.nonzero(sp.cos(value), "正切在余弦为零的角度无定义。")
            return Quantity(TRIG_FUNCTIONS[node.op](value), operand.numerator, operand.denominator)
        if value.is_Rational and max(abs(int(value.p)).bit_length(), int(value.q).bit_length()) > MAX_RADICAL_BITS:
            limited()
        if value.is_nonnegative is False:
            raise MathError("UNDEFINED", "负数在实数范围内没有平方根。")
        if value.is_nonnegative is not True:
            self.conditions.add(sp.Ge(value, 0, evaluate=False))
        return Quantity(sp.sqrt(value), operand.numerator, operand.denominator)

    def binary(self, node: Binary) -> Quantity:
        left, right = self.evaluate(node.left), self.evaluate(node.right)
        a, b = left.expression, right.expression
        ln, ld, rn, rd = left.numerator, left.denominator, right.numerator, right.denominator
        match node.op:
            case "+" | "-":
                numerator, denominator = ln * rd + rn * ld, ld * rd
                return Quantity(a + b if node.op == "+" else a - b, numerator, denominator)
            case "*":
                numerator, denominator = ln * rn, ld * rd
                return Quantity(a * b, numerator, denominator)
            case "/":
                numerator, denominator = ln * rd, ld * rn
                return Quantity(a / self.nonzero(b), numerator, denominator)
            case "log":
                self.positive(a, "实数对数的真数必须大于零。")
                self.positive(b, "实数对数的底数必须大于零且不能等于一。")
                self.nonzero(b - 1, "对数的底数不能等于一。")
                value = -sp.log(a, 1 / b) if b.is_Rational and b < 1 else sp.log(a, b)
                return Quantity(value, ln * rd, ld * rn)
            case "^":
                if b.is_Integer is not True:
                    raise MathError("UNSUPPORTED", "仅支持整数指数。")
                exponent = int(b)
                if abs(exponent) > MAX_EXPONENT:
                    limited()
                if exponent <= 0:
                    a = self.nonzero(a)
                if exponent < 0:
                    ln, ld = ld, ln
                numerator, denominator = ln.power(abs(exponent)), ld.power(abs(exponent))
                return Quantity(a ** exponent, numerator, denominator)
        raise AssertionError("unexpected operator")


def solve(text: str, require_equals: bool = False) -> dict:
    tree = parse(text, require_equals)
    evaluator = Evaluator()
    value = Quantity(normalize_rational(evaluator.evaluate(tree).expression)).expression
    if value.is_real is False:
        raise MathError("UNDEFINED", "该表达式在实数范围内无定义。")
    answer = sp.latex(value, ln_notation=True)
    conditions = sorted(sp.latex(condition, ln_notation=True) for condition in evaluator.conditions)
    if len(answer) + sum(map(len, conditions)) > MAX_RESULT:
        limited()
    result = {"kind": "answer", "latex": answer, "text": sp.sstr(value),
              "conditions": conditions, "warnings": []}
    if require_equals and evaluator.symbols and not evaluator.conditions and value.is_polynomial(*evaluator.symbols):
        result["polynomial"] = True
    if not value.free_symbols and value.has(sp.log, *TRIG_FUNCTIONS.values()):
        decimal = value.evalf(10)
        if isinstance(decimal, sp.Float) and decimal.is_finite:
            result["approximation"] = {"latex": r"\approx " + sp.latex(decimal), "text": "约等于 " + str(decimal)}
    return result
