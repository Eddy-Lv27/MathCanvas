import { CircleDot, Eraser, Grid3X3, Hand, Lasso, PenLine, ScanLine, Square } from "lucide-react";
import type { Paper, Tool } from "../types/ink";

const TOOLS = [
  { id: "pen", label: "钢笔", shortcut: "B", Icon: PenLine },
  { id: "eraser", label: "橡皮", shortcut: "E", Icon: Eraser },
  { id: "lasso", label: "套索", shortcut: "V", Icon: Lasso },
  { id: "hand", label: "手形", shortcut: "H", Icon: Hand },
] as const;

const PALETTE = [
  { color: "#23342d", label: "墨黑" },
  { color: "#2863a6", label: "靛蓝" },
  { color: "#a33d3b", label: "朱红" },
] as const;

const PAPERS = [
  { id: "blank", label: "空白纸", Icon: Square },
  { id: "dots", label: "点阵纸", Icon: CircleDot },
  { id: "grid", label: "方格纸", Icon: Grid3X3 },
] as const;

type Props = {
  tool: Tool;
  color: string;
  width: number;
  paper: Paper;
  showRegions: boolean;
  onTool: (tool: Tool) => void;
  onColor: (color: string) => void;
  onWidth: (width: number) => void;
  onPaper: (paper: Paper) => void;
  onRegions: () => void;
};

export function Toolbar(props: Props) {
  return (
    <div className="toolbar" aria-label="画布工具">
      <div className="toolbar-group drawing-tools" role="group" aria-label="编辑工具">
        {TOOLS.map(({ id, label, Icon, shortcut }) => (
          <button type="button" className="tool-button" key={id} aria-label={label} aria-pressed={props.tool === id}
            title={label + " (" + shortcut + ")"} onClick={() => props.onTool(id)}>
            <Icon size={17} /><span>{label}</span>
          </button>
        ))}
      </div>
      <div className="toolbar-rule" />
      <div className="toolbar-group pen-options">
        <div className="palette" role="group" aria-label="笔色">
          {PALETTE.map(({ color, label }) => (
            <button type="button" className="swatch" key={color} aria-label={label} aria-pressed={props.color === color}
              title={label} onClick={() => props.onColor(color)}>
              <span style={{ backgroundColor: color }} />
            </button>
          ))}
        </div>
        <label className="width-control" title="笔宽">
          <span className="width-stroke" style={{ height: Math.min(7, props.width) }} />
          <select aria-label="笔宽" value={props.width} onChange={event => props.onWidth(Number(event.target.value))}>
            <option value={1.5}>1.5 px</option><option value={2.5}>2.5 px</option>
            <option value={4}>4 px</option><option value={6}>6 px</option>
          </select>
        </label>
      </div>
      <div className="toolbar-group paper-options" role="group" aria-label="纸张与分组">
        <span className="toolbar-label">纸张</span>
        <div className="segmented" role="group" aria-label="纸张背景">
          {PAPERS.map(({ id, label, Icon }) => (
            <button className="icon-button" key={id} type="button" title={label} aria-label={label}
              aria-pressed={props.paper === id} onClick={() => props.onPaper(id)}>
              <Icon size={16} />
            </button>
          ))}
        </div>
        <button className="icon-button region-button" type="button" title="显示笔迹分组" aria-label="显示笔迹分组"
          aria-pressed={props.showRegions} onClick={props.onRegions}>
          <ScanLine size={18} />
        </button>
      </div>
    </div>
  );
}
