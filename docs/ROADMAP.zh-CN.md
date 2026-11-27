# FrameCut 路线图

当前状态：**M1 已完成 —— v0.1.0 已发布**（2026-11-27）

本文档记录开发里程碑与未来方向。面向用户的文档见
[README](../README.zh-CN.md)；实现细节见
[架构文档](ARCHITECTURE.md)（英文）。

## 里程碑

### M0 —— 技术验证（已完成）

在浏览器里跑通产品依赖的四条链路：

- mp4box.js 解封装 + WebCodecs 逐帧精确解码与随机定位
- 多图层实时合成（WebGL / Canvas）
- 浏览器内编码封装（VideoEncoder / AudioEncoder / mp4-muxer）产出可播放 MP4
- Electron + FFmpeg 作为桌面编码后端，消费同一份时间线 JSON

核心验收标准：**同一份时间线 JSON 既能被 Web 合成器消费，也能被 FFmpeg 消费**——
这条不变量至今仍是 `packages/core` 数据模型的设计核心。

### M1 —— 编辑体验（已完成，以 v0.1.0 发布）

- **M1-1 时间线内核 + Canvas UI**：纯函数编辑操作、自绘标尺 / 轨道 / 片段、
  拖拽 / 裁剪 / 缩放、localStorage 持久化
- **M1-2 预览播放器**：按需取帧、Canvas 2D 合成、画布直接操作（移动 / 缩放 /
  旋转）、带音量 / 淡入淡出 / 倍速关键帧的同步音频
- **M1-3 素材导入**：点击 / 拖拽导入、元数据 + 缩略图、OPFS 持久化、拖入时间线
- **M1-3+ 媒体管线**：后台任务队列、音频波形、视频胶片条、纯音频导入、素材丢失
  检测与重新定位、桌面端 720p 编辑代理
- **M1-4 工程能力**：统一撤销 / 重做历史（100 步）、`.framecut.json` 导入 / 导出
- **M1-5 导出**：浏览器内 H.264 + AAC MP4；桌面端逐帧 RGBA 经 IPC 送入本机 FFmpeg

### M2 —— 下一步

- WebGL 合成器替换 Canvas 2D（为 4K 与特效留出余量）
- 滤镜（LUT / 模糊等）、转场、字幕
- 轨道管理：新增 / 删除 / 排序
- 编解码专利与 FFmpeg（LGPL / GPL）许可审查，之后才考虑 stable 1.0
- 长时性能：更快的导出（可用时走 GPU 编码、并行解码）、长工程更低内存

## 发布策略

- 里程碑 tag 打在 `main` 上（`v0.1.0` …）；每个 release 附带 `pnpm desktop:dist`
  构建的 Windows 安装版 + 便携版
- 纯文档变更不升版本号
- `.framecut.json` 结构的不兼容变更会在 release notes 中明确说明

## 参与路线讨论

欢迎在 GitHub 提 issue 或 discussion。带样本文件与复现步骤的 bug 报告处理最快；
能对应到具体剪映 / PR 工作流的功能建议最容易评估。
