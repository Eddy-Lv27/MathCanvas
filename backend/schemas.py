"""Request boundaries for local math and strokes."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

MAX_POINTS = 8192
Identifier = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{1,128}$")]
Coordinate = Annotated[float, Field(ge=-1_000_000, le=1_000_000, allow_inf_nan=False)]
Size = Annotated[float, Field(ge=0, le=2_000_000, allow_inf_nan=False)]
Deadline = Annotated[int, Field(ge=1, le=3000)]


class WireModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Point(WireModel):
    x: Coordinate
    y: Coordinate
    t: Annotated[float, Field(ge=0, le=9_007_199_254_740_991, allow_inf_nan=False)]
    pressure: Annotated[float, Field(ge=0, le=1, allow_inf_nan=False)]


class Box(WireModel):
    x: Annotated[float, Field(ge=-1_000_020, le=1_000_020, allow_inf_nan=False)]
    y: Annotated[float, Field(ge=-1_000_020, le=1_000_020, allow_inf_nan=False)]
    width: Size
    height: Size


class Stroke(WireModel):
    id: Identifier
    pageId: Identifier | None = None
    points: Annotated[list[Point], Field(min_length=1, max_length=MAX_POINTS)]
    width: Annotated[float, Field(ge=0.5, le=20, allow_inf_nan=False)]
    color: Annotated[str, Field(pattern=r"^#[0-9A-Fa-f]{6}$")] = "#23342d"
    bbox: Box | None = None


class TaskRef(WireModel):
    taskId: Identifier
    pageId: Identifier
    regionId: Identifier
    revision: Annotated[int, Field(ge=0, le=9_007_199_254_740_991)]


class EqualsTrigger(WireModel):
    type: Literal["equals"]


class InkTask(TaskRef):
    action: Literal["auto", "calculate", "simplify", "solve", "plot", "command"] = "calculate"
    deadlineMs: Deadline = 3000
    strokes: Annotated[list[Stroke], Field(max_length=192)]
    commandStrokes: Annotated[list[Stroke], Field(max_length=32)] = Field(default_factory=list)
    bbox: Box | None = None
    trigger: EqualsTrigger | None = None
    rows: Annotated[list[Annotated[list[Identifier], Field(min_length=1, max_length=192)]],
                    Field(min_length=2, max_length=2)] | None = None

    @model_validator(mode="after")
    def bound_region(self):
        all_strokes = self.strokes + self.commandStrokes
        if (self.action == "command") != bool(self.commandStrokes) or (not self.strokes and self.action != "command"):
            raise ValueError("invalid command or formula ink")
        if sum(len(stroke.points) for stroke in all_strokes) > MAX_POINTS:
            raise ValueError("too many points")
        if sum(len(stroke.points) for stroke in self.commandStrokes) > 3072:
            raise ValueError("too many command points")
        if len({stroke.id for stroke in all_strokes}) != len(all_strokes):
            raise ValueError("duplicate stroke")
        if any(stroke.pageId is not None and stroke.pageId != self.pageId for stroke in all_strokes):
            raise ValueError("stroke from another page")
        if self.action in ("solve", "plot", "command") and self.trigger:
            raise ValueError("an implicit trigger cannot solve a relation")
        if self.rows is not None:
            row_ids = [stroke_id for row in self.rows for stroke_id in row]
            if self.action not in ("solve", "command") or sorted(row_ids) != sorted(stroke.id for stroke in self.strokes):
                raise ValueError("solve rows must partition the supplied strokes")
        return self


class TextTask(WireModel):
    latex: Annotated[str, Field(min_length=1, max_length=512)]
    deadlineMs: Deadline = 3000
    task: TaskRef | None = None
    action: Literal["calculate", "solve", "plot"] = "calculate"
