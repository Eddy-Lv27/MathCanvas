"""Generate numeric graph data from the same bounded AST used for calculation."""

from math import isfinite

import sympy as sp

from .engine import Evaluator
from .parser import Unary, Variable, function_definition, parse_problem, unsupported
from .relations import Comparison, bounded_poly, intervals, rational_parts


OPERATIONS = {sp.Add: "add", sp.Mul: "multiply", sp.Pow: "power", sp.Abs: "abs",
              sp.sin: "sin", sp.cos: "cos", sp.tan: "tan", sp.cot: "cot", sp.log: "log"}
TRANSCENDENTAL = (sp.sin, sp.cos, sp.tan, sp.cot, sp.log)


def finite_number(value):
    if value.is_real is not True:
        unsupported("无法在实数范围内绘制图像。")
    number = float(value)
    if not isfinite(number) or abs(number) > 1e12 or (number == 0 and value != 0):
        unsupported("图像的数值范围过大。")
    return number


def coefficients(poly):
    values = [finite_number(value) for value in reversed(poly.all_coeffs())]
    return values + [0.0] * (3 - len(values))


def numeric_expression(value, x):
    if value == x:
        return "x"
    if not value.free_symbols:
        return finite_number(value)
    operation = OPERATIONS.get(value.func)
    if operation is None:
        unsupported("图像含有未支持的运算。")
    return [operation, *(numeric_expression(arg, x) for arg in value.args)]


def periodic_cut(condition, x):
    factor = condition.lhs.as_coeff_Mul()[1]
    if (condition.rel_op != "!=" or condition.rhs != 0 or not factor.has(x) or
            factor.func not in (sp.sin, sp.cos, sp.tan, sp.cot)):
        return None
    phase = bounded_poly(factor.args[0], (x,), 1, real_coefficients=True)
    slope, offset = phase.all_coeffs()
    first = (sp.pi / 2 if factor.func in (sp.cos, sp.cot) else sp.S.Zero) - offset
    return first / slope, sp.pi / abs(slope)


def plot_function(text):
    definition = function_definition(text)
    if definition is None:
        unsupported("请写成 y=…、f(x)=… 或 g(x)=… 的单行函数。")
    name, body = definition
    relations = parse_problem("y=" + body)
    if len(relations) != 1 or relations[0].op != "=" or relations[0].left != Variable("y"):
        unsupported("请写成 y=…、f(x)=… 或 g(x)=… 的单行函数。")
    expression = relations[0].right
    evaluator = Evaluator()
    radical = isinstance(expression, Unary) and expression.op == "sqrt"
    numeric = evaluator.evaluate(expression.operand if radical else expression).expression
    x = sp.Symbol("x", real=True)
    if evaluator.symbols - {x}:
        unsupported("绘图右侧只能含自变量 x 和数值。")
    if radical and numeric.is_nonnegative is not True:
        evaluator.conditions.add(sp.Ge(numeric, 0, evaluate=False))
    function = sp.Pow(numeric, sp.S.Half, evaluate=False) if radical else numeric
    conditions = sorted(evaluator.conditions, key=sp.default_sort_key)
    checks, cuts = [], []
    for item in conditions:
        cut = periodic_cut(item, x)
        if cut is None:
            checks.append(Comparison(item.lhs, item.rel_op, item.rhs))
        else:
            cuts.append(cut)
    domain = intervals(x, checks, checks, real_coefficients=True)
    if domain == sp.S.EmptySet:
        unsupported("这个函数没有实数定义域。")
    if cuts or function.has(*TRANSCENDENTAL):
        rendering = {"expression": numeric_expression(function, x),
                     "periodicCuts": [{"origin": finite_number(origin), "step": finite_number(step)}
                                      for origin, step in cuts]}
        simplified = function
    else:
        numerator, denominator = rational_parts(numeric, x, real_coefficients=True)
        rendering = {"numerator": coefficients(numerator), "denominator": coefficients(denominator),
                     "radical": radical}
        simplified = numerator.as_expr() / denominator.as_expr()
        if radical:
            simplified = sp.sqrt(simplified)

    def excluded(value):
        return any(((value - origin) / step).is_integer is True for origin, step in cuts)

    components = domain.args if isinstance(domain, sp.Union) else (domain,)
    pieces, points, holes = [], [], set()
    for item in components:
        if isinstance(item, sp.FiniteSet):
            points.extend((finite_number(point), finite_number(function.subs(x, point)))
                          for point in item if not excluded(point))
            continue
        if not isinstance(item, sp.Interval):
            unsupported("当前无法分段表示这个定义域。")
        left = None if item.start == -sp.oo else finite_number(item.start)
        right = None if item.end == sp.oo else finite_number(item.end)
        pieces.append({"left": left, "right": right, "leftOpen": bool(item.left_open),
                       "rightOpen": bool(item.right_open)})
        for bound, value, is_open in ((left, item.start, item.left_open), (right, item.end, item.right_open)):
            if bound is not None and is_open and not domain.contains(value) and not excluded(value):
                # Evaluate the simplified expression at removable holes. Poles remain non-finite.
                height = simplified.subs(x, value)
                if height.is_real is True and height.is_finite is True and abs(height) <= 1e12:
                    holes.add((bound, finite_number(height)))
    if not pieces and not points:
        unsupported("这个函数没有实数定义域。")
    if cuts:
        k = sp.Symbol("k", integer=True)
        exclusions = [sp.ImageSet(sp.Lambda(k, origin + step * k), sp.S.Integers) for origin, step in cuts]
        domain = sp.Complement(domain, sp.Union(*exclusions), evaluate=False)
    return {"kind": "graph", "latex": name + "=" + sp.latex(function, ln_notation=True),
            "text": name + " = " + sp.sstr(function).replace("log(", "ln("),
            "conditions": sorted(sp.latex(item, ln_notation=True) for item in conditions), "domainLatex": sp.latex(domain),
            "graph": {**rendering, "pieces": pieces, "points": points, "holes": sorted(holes)}}
