# M1 试点：第四阶段 · 第54部分（5 句）

这是 V2.1 的 M1 第一批试点页面，独立于主应用（不改 `index.html`，不影响线上版本）。

## 语料（均来自《第四阶段第五十四部分_了解城市地标.md》原文）

| 类型 | ID | 句子 |
|---|---|---|
| 短句 | s4_54_160 | Hurry, get on! |
| 长句 | s4_54_016 | If you walk north for two blocks, you'll find a subway station. You'll be able to get on a train to the museum from there. |
| 连读/弱读 | s4_54_168 | How do you feel about taking the subway? |
| 否定 | s4_54_202 | You can't get on without a ticket. |
| 情景问答 | s4_54_103 | Excuse me, can I exchange money here? |

## 功能（对应 M1 任务）

- 盲听（默认不显示文字）
- 逐级提示：慢速(0.8x) / 语块分段 / 场景 / 关键词 / 英文 / 中文+讲解
- 三态听力自评：没听懂 / 听懂一部分 / 完全听懂（记录是否借助提示）
- 无字幕复测：隐藏文字、正常语速重听 → 能听懂 / 还不能
- 跟读录音：开始/停止录音、播放我的录音、原声、原声→我的对比
- 口语三态：说不出 / 不太顺 / 独立说出
- 记录：IndexedDB（`elp_pilot_v1`），支持导出/导入 JSON
- 音色切换：美音（Jenny）/ 英音（Sonia）
- 随身听（连续播放）：英停英 / 英中英 / 中停英，可设停顿 2–8 秒、循环；中文提示音已生成（`audio/zh/`，zh-CN-XiaoxiaoNeural）

## 音频

`pilot/audio/{us,gb}/{id}.mp3`，语块音频 `{id}_c1.mp3 ...`，由 `_gen_pilot_audio.py` 生成（edge-tts）。

## 本地运行

```bat
cd /d C:\Users\luohong\OneDrive\Desktop\多邻国\english-listening-pwa
python -m http.server 8770 --bind 127.0.0.1
```

电脑浏览器打开：<http://127.0.0.1:8770/pilot/>

> 录音需要安全上下文（HTTPS 或 localhost），所以 iPhone 通过局域网 http 访问时可以听但不能录音；
> 要在 iPhone 上完整测试，需把 `pilot/` 放到 HTTPS 站点（例如推送到现有 GitHub Pages 仓库下的 pilot 路径，公开——需确认后再做）。
