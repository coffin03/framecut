# FrameCut

[English](README.md) | [中文](README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen)](https://nodejs.org)
[![Browsers](https://img.shields.io/badge/Chrome%2FEdge-114%2B-orange)](https://caniuse.com/webcodecs)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)](https://www.electronjs.org)
[![Release](https://img.shields.io/github/v/release/coffin03/framecut)](https://github.com/coffin03/framecut/releases)
[![Status](https://img.shields.io/badge/status-M1%20complete-brightgreen)](docs/ROADMAP.zh-CN.md)

一个剪映风格的开源视频剪辑器，完全运行在你自己的电脑上——浏览器或桌面端均可。
无需上传、无需账号、无水印：FrameCut 用 WebCodecs 在本地完成解码、合成与编码，
导出的 MP4 可以完全在浏览器里生成，也可以调用本机 FFmpeg 完成。

项目正在活跃开发中，**M1 里程碑已完成**：时间线编辑、实时预览、素材导入、工程管理
与视频导出全部端到端可用。每个 [release](https://github.com/coffin03/framecut/releases)
都附带 Windows 预编译二进制（安装版 + 便携版）。

## 功能

**时间线编辑**

- 多轨时间线：片段可跨同类型轨道拖拽并自动避让，拖动边缘裁剪，`Ctrl+B` 在播放头分割，
  `Delete` 删除
- 剪映式浏览：滚轮横向平移，`Ctrl + 滚轮` 以光标为锚点缩放，另有对数刻度连续缩放滑杆
- `← / →` 逐帧微调，100 步撤销 / 重做，工程自动保存到本地
- 预览画布直接操作：拖动移动、四角手柄缩放、框底圆钮旋转，Shift 吸附

**实时预览**

- mp4box.js 解封装 + WebCodecs 硬件解码，跨 GOP 跳转自动回退关键帧重解
- 变换、不透明度、淡入淡出、混合模式与关键帧实时生效——预览即导出效果
- 每个片段的音量、淡入淡出与倍速关键帧同步到播放头，声音与画面一致

**素材库**

- 点击或拖拽导入；时长、分辨率、缩略图、音频波形与视频胶片条全部本地生成
- 导入的素材持久保存（浏览器 OPFS / 桌面磁盘），刷新不丢失
- 素材丢失自动检测，一键重新定位
- 桌面端为 4K 素材自动生成 720p 编辑代理保证剪辑流畅；导出始终读取原片，画质不受影响

**工程与导出**

- 便携的 `.framecut.json` 工程文件，导入时做结构校验
- Web 导出：浏览器内 VideoEncoder / AudioEncoder 直接产出 H.264 + AAC 的 MP4，
  素材不经过任何服务器
- 桌面端导出：同一套合成逻辑驱动本机 FFmpeg 进程，直接写入系统下载目录

## 快速开始

要求 Node 20+、Chrome / Edge 114+（需要 WebCodecs）。

```bash
pnpm install
pnpm assets      # 生成 1080p / 4K / 音频测试素材
pnpm dev         # http://localhost:5174 — Web 应用
```

桌面端（Electron + 本机 FFmpeg）——先启动 dev server，再开另一个终端：

```bash
pnpm desktop
```

**不想编译？** 直接到
[releases 页面](https://github.com/coffin03/framecut/releases) 下载最新的 Windows
安装版或便携版。

若 `pnpm install` 提示 `Ignored build scripts: electron, esbuild, ffmpeg-static`，
执行一次 `pnpm rebuild electron esbuild ffmpeg-static`。FFmpeg 解析顺序：
`FRAMECUT_FFMPEG` 环境变量 → `ffmpeg-static` → 系统 PATH。

## 工作原理

一个时间线模型驱动全部链路：`packages/core` 持有纯函数编辑操作与帧求值
（`layersAt`），浏览器合成器与桌面端 FFmpeg 管线消费同一份工程 JSON，因此预览与导出
不会不一致。

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — 管线、素材策略与导出细节
- [docs/BENCHMARKS.md](docs/BENCHMARKS.md) — 解码 / 合成 / 导出实测数据

## 文档

- [架构 Architecture](docs/ARCHITECTURE.md)
- [性能数据 Benchmarks](docs/BENCHMARKS.md)
- [路线图 Roadmap](docs/ROADMAP.md) · [中文路线图](docs/ROADMAP.zh-CN.md)
- [贡献指南 Contributing](CONTRIBUTING.md) · [行为准则 Code of Conduct](CODE_OF_CONDUCT.md)

## 已知限制

- 只支持 MP4 / MOV 封装；预览依赖 WebCodecs，仅 Chrome / Edge 114+ 可用
- 合成为 Canvas 2D，滤镜、转场与字幕尚未实现（计划在 M2）
- 导出固定 H.264 + AAC，逐帧串行渲染（Web 约 0.5× 实时，桌面端约 0.27× 实时）
- Web 端素材保存在浏览器内（OPFS / localStorage），清理站点数据会丢失导入的素材与缓存
- 编解码专利与 FFmpeg 的 LGPL/GPL 许可尚未处理，生产使用前请阅读
  [路线图](docs/ROADMAP.zh-CN.md)

## 贡献

欢迎提交 issue、功能建议与 pull request。请先阅读
[贡献指南](CONTRIBUTING.md)，并遵守
[行为准则](CODE_OF_CONDUCT.md)。

## 许可

[MIT](LICENSE)。FFmpeg 以独立进程调用，使用 LGPL 构建以避免传染。
