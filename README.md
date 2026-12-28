# LocalLeaf — 仿 Overleaf 的轻量本地 LaTeX 论文工作台

**LocalLeaf** 是一个零外部 Python 依赖、完全离线可用的本地网页版 LaTeX 阅览与编辑工作台。它复刻了 Overleaf 经典的三栏视觉布局（文件树与大纲 / 语法高亮代码区 / 高清 PDF 预览），支持在浏览器中**一键编译本地 TeX 项目**并无闪烁刷新右侧 PDF，同时提供 **SyncTeX 正反向双向跳转**。

---

## 核心特性

- **仿 Overleaf 三栏界面**：深色外框搭配高对比度亮色代码区（支持一键切换暗色代码区），可拖拽分隔条自由调整各栏宽度，支持「双栏 / 仅代码 / 仅 PDF」三种布局。
- **离线 LaTeX 语法高亮编辑器**：本地内置 CodeMirror 5（`stex` 模式），完整支持行号、自动换行、括号匹配、`Ctrl+F` 查找替换、字号缩放，以及快捷插入 `\textbf{}`、`\textit{}`、`$...$`、`\cite{}`、`\ref{}`、`\texttt{}`。
- **文件树与自动大纲**：支持目录筛选、新建文件、显示/隐藏 LaTeX 中间文件、图片与 PDF 附件预览；左下角「文件大纲」自动解析全部 `\section` / `\subsection` / `Fig.` / `Table`，点击即定位到对应源码行。
- **一键本地编译与错误定位**：点击绿色「重新编译」按钮（或 `Ctrl+Enter`）自动保存并调用本机 `pdflatex` / `bibtex`，支持「完整（`+bibtex`）」与「快速（`pdflatex×2`）」两种模式；编译完成后右侧 PDF 自动保持原滚动位置刷新，点击日志角标可展开错误/警告并点击跳行。
- **SyncTeX 双向定位**：
  - 点击中缝悬浮 **`→`** 按钮：从当前 TeX 光标行精准跳转到对应 PDF 页面并高亮提示；
  - **双击右侧 PDF 任意位置**：自动反跳回对应的 `.tex` 源码行。
- **零额外依赖、全离线运行**：后端仅使用 Python 标准库（`http.server`），前端 CodeMirror 与 PDF.js 均已本地打包在 `vendor/` 中，断网环境也可直接使用。

---

## 环境要求

1. **Python 3.8+**（无需安装任何第三方 pip 包）
2. 本机已安装 LaTeX 编译工具链并加入 `PATH`（Windows 推荐 **MiKTeX**，Linux/macOS 推荐 **TeX Live**），包含：
   - `pdflatex`
   - `bibtex`（用于参考文献完整编译）
   - `synctex`（可选，用于正反向跳转；MiKTeX 与 TeX Live 默认自带）

---

## 快速开始与使用命令

### 1. 克隆仓库

```bash
git clone https://github.com/nanfangxiansheng/localleaf.git
cd localleaf
```

### 2. 启动工作台

#### 方式一：打开指定论文目录（最常用）

**Windows（PowerShell / CMD）：**

```powershell
python server.py --dir C:\path\to\your\paper --port 8765
```

或使用自带批处理脚本（启动后自动打开浏览器）：

```powershell
.\start_localleaf.bat C:\path\to\your\paper 8765
```

**macOS / Linux：**

```bash
python3 server.py --dir /path/to/your/paper --port 8765
# 或
./start_localleaf.sh /path/to/your/paper 8765
```

#### 方式二：在论文目录内直接运行（自动识别当前目录）

如果当前终端目录中存在 `.tex` 文件，直接运行即可自动加载当前目录并识别主 `.tex` 文件：

```powershell
cd C:\path\to\your\paper
python C:\path\to\localleaf\server.py
```

#### 方式三：试运行内置示例文档

在不指定 `--dir` 且当前目录无 `.tex` 文件时，默认打开仓库自带的最小示例 `example/main.tex`：

```powershell
python server.py
```

启动后在浏览器访问：

```text
http://127.0.0.1:8765/
```

---

## 命令行参数

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `--dir` | 当前目录（含 `.tex` 时）或 `./example` | LaTeX 论文项目根目录 |
| `--main` | 自动检测（优先 `main.tex`） | 主 `.tex` 文件名（相对于 `--dir`） |
| `--host` | `127.0.0.1` | 监听地址（如需局域网访问可设为 `0.0.0.0`） |
| `--port` | `8765` | 监听端口 |

示例（指定主文件为 `Template.tex`、端口 `9000`）：

```powershell
python server.py --dir C:\path\to\paper --main Template.tex --port 9000
```

---

## 常用快捷键与操作

| 快捷键 / 操作 | 功能 |
| --- | --- |
| `Ctrl + S` / `Cmd + S` | 保存当前打开的文件 |
| `Ctrl + Enter` / `Cmd + Enter` | 保存并触发重新编译 |
| `Ctrl + F` / `Cmd + F` | 在代码编辑器中查找 |
| 点击中缝 `→` 按钮 | SyncTeX 正向跳转（当前 TeX 行 → 对应 PDF 页） |
| 双击右侧 PDF 任意段落 | SyncTeX 反向跳转（PDF 位置 → 对应 TeX 行） |
| 点击右上角 `◐` 按钮 | 切换 PDF 护眼暗色反转模式 |
| 拖动左右分隔条 | 自由调节文件树、代码区与 PDF 区宽度 |

---

## 仓库目录结构

```text
localleaf/
├── server.py            # 纯 Python 标准库后端（文件读写、pdflatex/bibtex 编译、SyncTeX 接口）
├── start_localleaf.bat  # Windows 一键启动脚本
├── start_localleaf.sh   # macOS / Linux 一键启动脚本
├── static/              # Overleaf 风格前端页面（index.html / style.css / app.js）
├── vendor/              # 本地离线前端库（CodeMirror 5 + PDF.js）
├── example/             # 最小演示用 LaTeX 示例文档
└── README.md            # 中文使用说明
```
