"""A bounded grammar for arithmetic and real relations."""

from dataclasses import dataclass
import re


MAX_TEXT = 512
MAX_TOKENS = 180
MAX_NODES = 96
MAX_DEPTH = 20
MAX_DIGITS = 18
VARIABLES = frozenset("abcmnxyz")
CONSTANTS = frozenset(("pi", "e"))
TRIG = frozenset(("sin", "cos", "tan"))
LOGS = frozenset(("ln", "lg", "log"))
FUNCTIONS = TRIG | LOGS


class MathError(ValueError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


class MissingLogBase(MathError):
    def __init__(self):
        super().__init__("INVALID", "请写明对数底数，例如 log₂(8)，或使用 ln、lg。")


@dataclass(frozen=True, slots=True)
class Literal:
    numerator: int
    denominator: int


@dataclass(frozen=True, slots=True)
class Variable:
    name: str


@dataclass(frozen=True, slots=True)
class Constant:
    name: str


@dataclass(frozen=True, slots=True)
class Unary:
    op: str
    operand: "Expression"


@dataclass(frozen=True, slots=True)
class Binary:
    op: str
    left: "Expression"
    right: "Expression"


Expression = Literal | Variable | Constant | Unary | Binary


@dataclass(frozen=True, slots=True)
class Relation:
    left: Expression
    op: str
    right: Expression


TOKEN = re.compile(r"\\[a-zA-Z]+|\\[ ,!;:]|[a-zA-Z]+|[0-9]+(?:\.[0-9]*)?|\.[0-9]+|<=|>=|!=|[^\s]")
SUPER = re.compile("[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]+")
SUPER_MAP = str.maketrans("⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺", "0123456789-+")
SUBSCRIPT = re.compile("[₀₁₂₃₄₅₆₇₈₉]+")
SUBSCRIPT_MAP = str.maketrans("₀₁₂₃₄₅₆₇₈₉", "0123456789")
DEGREE_MARK = re.compile(r"\^\s*(?:\{\s*(?:\\circ|°)\s*\}|\\circ(?![a-zA-Z])|°)|\\degree(?![a-zA-Z])")
FORMATTED_NAME = re.compile(r"\\(?:mathrm|operatorname)\s*\{\s*(sin|cos|tan|ln|lg|log|e)\s*\}")
FUNCTION_HEAD_MARKUP = re.compile(
    r"\\(?:left|right|displaystyle|mathrm|mathsf|mathit|mathbf|mathtt|operatorname)(?![a-zA-Z])|\\[ ,!;:]|[\s{}]"
)
GLYPHS = str.maketrans("−×÷·⋅∗＝＋－（）０１２３４５６７８９", "-*/***=+-()0123456789")
FORMAT = {r"\,", r"\;", r"\:", r"\!", r"\ ", r"\quad", r"\qquad"}
COMMANDS = {
    r"\frac": "frac", r"\tfrac": "frac", r"\dfrac": "frac",
    r"\sqrt": "radical", r"\times": "*", r"\cdot": "*", r"\div": "/",
    r"\pi": "pi", "π": "pi",
    **{"\\" + name: name for name in FUNCTIONS},
}
RELATIONS = frozenset(("=", "<", ">", "<=", ">=", "!="))
RELATION_SYMBOLS = {
    "≤": "<=", "≥": ">=", "≠": "!=", "＜": "<", "＞": ">",
    r"\le": "<=", r"\leq": "<=", r"\leqslant": "<=",
    r"\ge": ">=", r"\geq": ">=", r"\geqslant": ">=",
    r"\ne": "!=", r"\neq": "!=", r"\lt": "<", r"\gt": ">",
}


def invalid(message: str):
    raise MathError("INVALID", message)


def unsupported(message: str):
    raise MathError("UNSUPPORTED", message)


def math_text(text: str, *, glyphs=GLYPHS) -> str:
    if len(text) > MAX_TEXT:
        raise MathError("LIMIT", "表达式过长。")
    text = text.strip().translate(glyphs)
    for start, end in (("$$", "$$"), ("$", "$"), (r"\(", r"\)"), (r"\[", r"\]")):
        if text.startswith(start) and text.endswith(end) and len(text) > len(start) + len(end):
            return text[len(start):-len(end)].strip()
    return text


def function_definition(text: str) -> tuple[str, str] | None:
    head, equals, body = math_text(text).partition("=")
    if equals:
        name = FUNCTION_HEAD_MARKUP.sub("", head).lower()
        if name in ("y", "f(x)", "g(x)"):
            return name, body
    return None


def lex(text: str, relations: bool = False) -> list[str]:
    text = FORMATTED_NAME.sub(r" \1 ", text)
    text = DEGREE_MARK.sub("°", text)
    text = SUPER.sub(lambda match: "^{" + match[0].translate(SUPER_MAP) + "}", text)
    text = SUBSCRIPT.sub(lambda match: "_{" + match[0].translate(SUBSCRIPT_MAP) + "}", text)
    raw = TOKEN.findall(text)
    tokens = []
    for i, token in enumerate(raw):
        if token in FORMAT or (i == 0 and token == r"\displaystyle"):
            continue
        if token in (r"\left", r"\right"):
            expected = ("(", "|") if token == r"\left" else (")", "|")
            if i + 1 == len(raw) or raw[i + 1] not in expected:
                unsupported("仅支持圆括号和绝对值定界符。")
            continue
        if token in FUNCTIONS or token in CONSTANTS:
            tokens.append(token)
        elif token.isascii() and token.isalpha() and token not in ("sqrt", "abs"):
            if len(token) > 3 or any(letter not in VARIABLES and letter != "e" for letter in token):
                unsupported("含有未支持的变量或函数。")
            tokens.extend(token)
        elif token in COMMANDS:
            tokens.append(COMMANDS[token])
        elif relations and (token in RELATIONS or token in RELATION_SYMBOLS):
            tokens.append(RELATION_SYMBOLS.get(token, token))
        elif token in ("sqrt", "abs", "√", "+", "-", "*", "/", "^", "(", ")", "{", "}", "|", "=", "_", "°"):
            tokens.append(token)
        elif token[0] in "0123456789" or (token.startswith(".") and len(token) > 1):
            tokens.append(token)
        else:
            unsupported("含有未支持的符号或格式。")
    if len(tokens) > MAX_TOKENS:
        raise MathError("LIMIT", "表达式符号过多。")
    return tokens


def tokens_for(text: str, require_equals: bool = False) -> list[str]:
    tokens = lex(math_text(text))
    if tokens and tokens[-1] == "=":
        tokens.pop()
    elif require_equals and "=" not in tokens:
        raise MathError("UNCERTAIN", "未识别到末尾等号。可核对原式后计算。")
    if "=" in tokens:
        unsupported("含中间等号的算式请用「求解」。")
    return tokens


class Parser:
    def __init__(self, tokens: list[str]):
        self.tokens = tokens
        self.index = 0
        self.nodes = 0

    @property
    def current(self) -> str:
        return self.tokens[self.index] if self.index < len(self.tokens) else ""

    def take(self) -> str:
        token = self.current
        if token:
            self.index += 1
        return token

    def expect(self, token: str):
        if self.take() != token:
            invalid("括号或运算格式不完整。")

    def node(self, item: Expression) -> Expression:
        self.nodes += 1
        if self.nodes > MAX_NODES:
            raise MathError("LIMIT", "表达式运算项过多。")
        return item

    def expression(self, precedence=0, depth=0, stop="") -> Expression:
        if depth > MAX_DEPTH:
            raise MathError("LIMIT", "表达式嵌套过深。")
        token = self.take()
        if token in ("+", "-"):
            left = self.node(Unary(token, self.expression(25, depth + 1, stop)))
        else:
            left = self.with_degree(self.atom(token, depth))

        while self.current and self.current != stop:
            operator = self.current
            binding = {"+": 10, "-": 10, "*": 20, "/": 20, "^": 30}.get(operator)
            implicit = binding is None and self.starts_factor(operator)
            if implicit:
                binding = 20
            if binding is None or binding < precedence:
                break
            if not implicit:
                self.take()
            grouped_divisor = self.current == "(" or self.current == "{"
            right = self.expression(binding + (operator != "^"), depth + 1, stop)
            if operator == "/" and not grouped_divisor and self.starts_factor(self.current):
                invalid("请用括号明确斜杠分母，或在分数后写出乘号。")
            left = self.node(Binary("*" if implicit else operator, left, right))
        return left

    @staticmethod
    def starts_factor(token: str) -> bool:
        return token in VARIABLES or token in CONSTANTS or token in FUNCTIONS or token in (
            "(", "{", "frac", "radical", "sqrt", "√", "abs",
        )

    def with_degree(self, value: Expression) -> Expression:
        if self.current != "°":
            return value
        self.take()
        return self.node(Unary("degrees", value))

    def group(self, closing: str, depth: int) -> Expression:
        value = self.expression(0, depth + 1, closing)
        self.expect(closing)
        return value

    def braces(self, depth: int) -> Expression:
        self.expect("{")
        return self.group("}", depth)

    def function_argument(self, depth: int) -> Expression:
        token = self.take()
        if token == "(":
            return self.group(")", depth)
        if token == "{":
            return self.with_degree(self.group("}", depth))
        if token and (token in CONSTANTS or token in VARIABLES or token in ("frac", "radical") or
                      token[0] in ".0123456789"):
            value = self.with_degree(self.atom(token, depth + 1))
            if self.current in ("*", "/", "^") or self.starts_factor(self.current):
                invalid("请用括号明确三角函数或对数的参数范围。")
            return value
        invalid("请为三角函数或对数填写参数，例如 sin(π/6)。")

    def atom(self, token: str, depth: int) -> Expression:
        if token in VARIABLES:
            return self.node(Variable(token))
        if token in CONSTANTS:
            return self.node(Constant(token))
        if token in TRIG:
            return self.node(Unary(token, self.function_argument(depth)))
        if token in LOGS:
            if token == "log":
                if self.current != "_":
                    raise MissingLogBase()
                self.take()
                if self.current == "{":
                    base = self.braces(depth)
                elif self.current in CONSTANTS or self.current in VARIABLES or (
                    self.current and self.current[0] in ".0123456789"
                ):
                    base = self.atom(self.take(), depth + 1)
                else:
                    invalid("请写明对数底数，例如 log₂(8)。")
            else:
                base = self.node(Constant("e") if token == "ln" else Literal(10, 1))
            return self.node(Binary("log", self.function_argument(depth), base))
        if token in ("(", "{", "|"):
            result = self.group({"(": ")", "{": "}", "|": "|"}[token], depth)
            return self.node(Unary("abs", result)) if token == "|" else result
        if token == "frac":
            return self.node(Binary("/", self.braces(depth), self.braces(depth)))
        if token == "radical":
            return self.node(Unary("sqrt", self.braces(depth)))
        if token in ("sqrt", "abs"):
            self.expect("(")
            return self.node(Unary(token, self.group(")", depth)))
        if token == "√":
            start = self.take()
            if start not in ("(", "{") and (not start or start[0] not in ".0123456789"):
                invalid("请用括号明确根号范围。")
            return self.node(Unary("sqrt", self.atom(start, depth + 1)))
        if token and token[0] in ".0123456789":
            integer, _, decimal = token.partition(".")
            if len(integer) + len(decimal) > MAX_DIGITS:
                raise MathError("LIMIT", "单个数字位数超出范围。")
            return self.node(Literal(int(integer + decimal), 10 ** len(decimal)))
        invalid("缺少运算项，或符号顺序有误。")


def parse(text: str, require_equals: bool = False) -> Expression:
    parser = Parser(tokens_for(text, require_equals))
    if not parser.current:
        invalid("请输入一个完整表达式。")
    result = parser.expression()
    if parser.current:
        invalid("表达式未能完整解析。")
    return result


def has_outer_braces(text: str) -> bool:
    if not text.startswith("{") or not text.endswith("}"):
        return False
    depth = 0
    for i, char in enumerate(text):
        depth += (char == "{") - (char == "}")
        if depth == 0:
            return i == len(text) - 1
    return False


def parse_problem(text: str) -> tuple[Relation, ...]:
    text = math_text(text).replace("\r\n", "\n").replace("\r", "\n").replace("；", ";")
    if text.startswith(r"\left\{") and text.endswith(r"\right."):
        text = text[len(r"\left\{"):-len(r"\right.")].strip()
    elif has_outer_braces(text) and (";" in text or "\n" in text or r"\\" in text):
        text = text[1:-1].strip()
    for name in ("cases", "aligned"):
        start, end = r"\begin{" + name + "}", r"\end{" + name + "}"
        if text.startswith(start) and text.endswith(end):
            text = text[len(start):-len(end)].replace("&", "")
            break

    # LaTeX line breaks may be followed by formatting whitespace and a newline.
    rows = [row.strip() for row in re.split(r"\\\\[ \t]*\n?|\n|(?<!\\);", text) if row.strip()]
    if not rows:
        invalid("请输入要解的方程或不等式。")
    if len(rows) > 2:
        unsupported("目前的方程组支持两行方程。")

    relations = []
    nodes = tokens = 0
    for row in rows:
        parser = Parser(lex(row, relations=True))
        tokens += len(parser.tokens)
        left = parser.expression()
        op = parser.take()
        if op not in RELATIONS:
            invalid("每行请输入一个完整的等式或不等式。")
        right = parser.expression()
        if parser.current:
            invalid("每行只支持一个关系符号。")
        nodes += parser.nodes + 1
        if nodes > MAX_NODES or tokens > MAX_TOKENS:
            raise MathError("LIMIT", "方程或不等式超出复杂度上限。")
        relations.append(Relation(left, op, right))
    if len(relations) == 2 and any(relation.op != "=" for relation in relations):
        unsupported("目前的两行求解仅支持方程组。")
    return tuple(relations)
