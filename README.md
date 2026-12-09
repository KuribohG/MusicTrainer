# MusicTrainer

扒带、练琴用的播放器：把一段音乐放慢、移调、反复循环着听。Windows、macOS、Linux 都能用。

![MusicTrainer 主界面](docs/screenshot.png)

## 下载

到 [Releases](https://github.com/KuribohG/MusicTrainer/releases) 页面下载最新版本：

| 文件 | 适用 |
| --- | --- |
| `MusicTrainer-版本号-win-x64-setup.exe` | Windows 安装包 |
| `MusicTrainer-版本号-win-x64-portable.exe` | Windows 免安装版，下载后直接运行 |
| `MusicTrainer-版本号-mac-arm64.dmg` | Apple 芯片的 Mac（M1 及之后） |
| `MusicTrainer-版本号-mac-x64.dmg` | Intel 芯片的 Mac |

这些安装包没有购买证书做代码签名，第一次打开时系统会拦一下：

- **Windows**：出现“Windows 已保护你的电脑”时，点“更多信息”，再点“仍要运行”。
- **macOS**：提示无法验证开发者时，到“系统设置 → 隐私与安全性”里点“仍要打开”。
  也可以在终端里执行 `xattr -cr /Applications/MusicTrainer.app` 后再打开。

## 能做什么

- **变速不变调**：20%–200%，放慢后音高不变。
- **变调不变速**：上下各 12 个半音，另有 ±50 音分微调（对付没调准的录音）；可选“保持人声音色”。
- **A‑B 循环**：在波形上拖出一段即可循环；拖边缘微调；可保存 9 段循环，用数字键调出。
- **循环渐快**：每循环一遍自动加快几个百分点，直到目标速度。
- **标记**：给段落加旗标并命名；双击两个标记之间的空白，直接循环那一段。
- **钢琴频谱**：实时显示正在响的音落在哪些琴键上；点琴键会发出参考音。
- **声道**：立体声、仅左、仅右、单声道、消除中置人声。
- **导出**：把整首或循环段按当前速度和音高导出为 WAV、MP3、FLAC、M4A、OGG、Opus。
- **记忆**：每个文件的速度、音高、循环、标记和播放位置都会记住，下次打开自动恢复。
- 中文 / English 界面，明 / 暗两套主题。

## 支持的格式

解码用的是随程序附带的 FFmpeg，所以它能读的都能打开：MP3、FLAC、WAV、AIFF、M4A/AAC、OGG、Opus、
WMA、APE、WavPack、TTA、AC3、DTS、AMR、CAF、AU 等音频，以及 MP4、MKV、MOV、AVI、WebM、FLV
等视频里的音轨。打开方式：拖进窗口、`Ctrl+O`、或在命令行里把文件路径跟在程序后面。

## 运行

需要 [Node.js](https://nodejs.org) 22 或更新版本。

```powershell
npm install
```

```powershell
npm start
```

如果电脑要通过代理上网，`npm install` 下载 Electron 时可能报 `fetch failed`，先设置这两个环境变量再装：

```powershell
$env:NODE_USE_ENV_PROXY = '1'; $env:ELECTRON_GET_USE_PROXY = '1'; npm install
```

## 打包成安装程序

```powershell
npm run dist
```

产物在 `dist/` 里：Windows 是安装包和免安装的单文件版，macOS 是 dmg，Linux 是 AppImage 和 deb。
每个系统的安装包要在对应的系统上打。只想要一个能直接运行的文件夹，用 `npm run dist:dir`。
打 Linux 的 deb 包之前，需要先在 `package.json` 里补上 `author`（姓名和邮箱）。

## 发布新版本

推送一个以 `v` 开头的标签，GitHub Actions 就会在 Windows 和 macOS 上打包，并把安装包发布到
Releases 页面：

```powershell
git tag v0.2.0
```

```powershell
git push origin v0.2.0
```

- 版本号取自标签，不需要改 `package.json`。
- 标签里带 `-` 的（例如 `v0.2.0-beta.1`）会标成预发布版本。
- 每次推送到 `main` 也会打一遍包，但不发布；安装包可以在那次运行的 Artifacts 里下载，保留 14 天。

流程定义在 [.github/workflows/release.yml](.github/workflows/release.yml)。

## 快捷键

| 按键 | 作用 |
| --- | --- |
| 空格 | 播放 / 暂停 |
| Enter | 回到起点（循环开启时为 A 点）重新播放 |
| ← → | 后退 / 前进 2 秒，按住 Shift 为 10 秒 |
| Ctrl ← → | 跳到上一个 / 下一个标记 |
| Home | 回到开头 |
| ↑ ↓ | 速度 ±5%，按住 Shift 为 ±1% |
| = − | 升 / 降半音 |
| A、B | 把循环起点 / 终点设在当前位置 |
| L | 开关循环 |
| C | 清除循环 |
| S | 保存当前循环 |
| 1–9 | 调出保存的循环 |
| M | 在当前位置加标记 |
| Z | 缩放到循环段 |
| Ctrl + − 0 | 放大 / 缩小 / 显示全曲 |
| 滚轮 | 缩放波形；Shift + 滚轮左右滚动 |
| Ctrl O、Ctrl E | 打开文件、导出音频 |

程序里按 `F1` 也能看到这张表。

## 已知限制

- 整首曲子会解码到内存里，每分钟约占 23 MB。歌曲没问题，几个小时的录音可能放不下，请先截取。
- 只变速时音高是准的。变调时，输出会比目标略高，音越低越明显：用纯音实测，440 Hz 附近约 2 音分，
  110 Hz 附近约 5–10 音分，更低的贝斯音区可到十几音分。这是所用变速算法的特性；需要对着它调音时，
  请以原调播放。
- 钢琴频谱显示的是变调之后实际听到的音高。
- 带处理的导出一次最长 30 分钟；原速原调导出没有这个限制。
- 目前没有自动识别和弦、节拍的功能，也不显示视频画面。

## 测试

```powershell
npm test
```

会启动真正的程序，用键盘鼠标操作一遍，并测量实际输出的声音（速度、音高、循环范围、导出文件、
十多种格式的解码）。

## 代码结构

| 路径 | 内容 |
| --- | --- |
| `src/main/main.js` | Electron 主进程：窗口、菜单、文件对话框、与界面之间的通信 |
| `src/main/media.js` | 调用 FFmpeg 读取文件信息、解码、导出编码 |
| `src/renderer/engine.js` | 播放引擎：变速、变调、循环、声道、离线渲染 |
| `src/renderer/waveform.js` | 波形、循环区、标记的绘制和鼠标操作 |
| `src/renderer/spectrum.js` | 钢琴频谱 |
| `src/renderer/app.js` | 界面逻辑、快捷键、导出、会话记忆 |
| `src/renderer/i18n.js` | 中英文文案 |

## 许可

本项目以 GPL‑3.0‑or‑later 发布，因为随附的 FFmpeg 构建是 GPL 许可。变速变调使用
[Signalsmith Stretch](https://signalsmith-audio.co.uk/code/stretch/)（MIT），界面数字字体为
Old Standard TT（SIL OFL）。
