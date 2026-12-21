# MathCanvas
这是一个手写计算器项目，覆盖高中以内的计算。

Windows 上的本地手写数学草稿纸。当前版本为 0.6.3，提供 Web 画布和 Electron 桌面端源码。手写识别和计算在本机完成。

## 快速开始

1. 准备 Windows x64、Python 3.11 x64（含 pip 并加入 PATH）、Node.js 24（含 npm）、支持 CUDA 12.6 的 NVIDIA 显卡驱动和 Microsoft Visual C++ x64 运行库。建议预留 15 GB 磁盘空间。
2. 克隆仓库或下载 ZIP，完整解压到可写目录。
3. 联网双击 `Start-MathCanvas.cmd`，等待浏览器打开本地画布。首次启动会创建独立环境，安装依赖，从 PaddlePaddle 在 Hugging Face 上的仓库下载 [UniMERNet](https://huggingface.co/PaddlePaddle/UniMERNet) 和 [PP-OCRv5_mobile_rec](https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_rec)，并校验 SHA-256。模型约 1.66 GB，加上运行库总计需数 GB 流量。
4. 使用时保持启动窗口打开，关闭窗口即可停止服务。依赖和模型准备完成后可离线启动。

## 手写示例

| 在画布上书写 | 功能 |
| --- | --- |
| `2+3=`、`√9=`、`sin(π/6)=` 或 `ln(e)=` | 自动计算 |
| `(x+1)²=` | 展开多项式 |
| `(x-1)²=1`，下方写「解：」 | 求解方程，也支持方程组和不等式 |
| `f(x)=sin(x)+1`，下方写「图：」 | 绘制函数图像 |

两个指令都可以省略冒号。鼠标移到答案上可检查识别内容或移除结果。

## 模型与故障排查

在项目根目录打开 PowerShell。仅下载或修复模型可运行 `.\Start-MathCanvas.cmd --models-only`。下载中断后再次运行可尝试续传。模型保存在 `models/unimernet` 和 `models/pp-ocrv5-mobile`。版本及校验值见[模型清单](backend/recognition/catalog.py)。

首次安装需能访问 PyPI、Paddle 官方下载站、npm 和 Hugging Face。启动失败可检查 `.run/backend.log` 和 `.run/frontend.log`。

## 测试与构建

以下命令在项目根目录的 PowerShell 中执行。仅使用 Web 画布时无需构建桌面端。

```powershell
.\Start-MathCanvas.cmd --prepare-only
.\.venv-phase2\Scripts\python.exe -m unittest discover -s tests/phase6 -v
npm --prefix frontend test
```

构建 Windows 桌面安装包需要额外安装 Electron 依赖。

```powershell
npm --prefix desktop ci
.\scripts\phase6\package-windows.ps1
```

在 `release/nsis-web` 中将安装器和同版本的 `.nsis.7z` 数据包放在同一目录，双击安装器。源码仓库不包含预编译安装包、模型权重或用户笔迹。
