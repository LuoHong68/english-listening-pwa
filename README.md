# 英语听力训练 PWA

盲听 / 跟读 两种模式的英语听力练习应用（原生 HTML/CSS/JS，无构建步骤）。

## 目录结构

```
english-listening-pwa/
├── generate_audio.py   # 第一步：解析资料 + 生成 data.json + edge-tts 配音
├── data.json           # 学习条目 [{id, stage, section, type, text, translation}]
├── audio/
│   ├── us/{id}.mp3     # 美音 en-US-JennyNeural
│   └── gb/{id}.mp3     # 英音 en-GB-SoniaNeural
├── index.html          # PWA 页面
├── style.css
├── app.js
├── manifest.json
├── sw.js               # Service Worker（离线缓存）
├── icons/              # 192 / 512 图标
└── README.md
```

## 1. 生成数据与音频

```bash
# 只跑一小部分验证（第三阶段第 1 部分）
python generate_audio.py --stages 3 --parts 1

# 全量（三个阶段全部部分）
python generate_audio.py

# 只生成 data.json，不合成音频
python generate_audio.py --no-audio

# 只生成一种口音
python generate_audio.py --voice us
```

- 已存在的 mp3 会自动跳过（断点续传），可反复运行补缺
- 资料/翻译路径在 `generate_audio.py` 顶部配置
- 第三阶段第 20–30 部分暂无中文翻译，`translation` 留空，页面只显示英文

## 2. 本地预览

```bash
cd english-listening-pwa
python -m http.server 8770
```

浏览器打开 <http://127.0.0.1:8770/>

> 注意：Service Worker / 离线功能需要 `localhost` 或 HTTPS 才生效；直接双击 `index.html`（file://）不行。

## 3. 部署到 GitHub Pages

1. 在 GitHub 上新建仓库，例如 `english-listening-pwa`（Public）
2. 把本目录所有文件推到仓库根目录：

```bash
cd english-listening-pwa
git init
git add .
git commit -m "English listening PWA"
git branch -M main
git remote add origin https://github.com/<你的用户名>/english-listening-pwa.git
git push -u origin main
```

> 注意：`audio/` 有上万个 mp3、总量几百 MB，建议一次只推一个阶段，或者用 Git LFS；GitHub 单仓库建议不超过 1 GB。
> 若 `data.json` 很大也正常，几 MB 没问题。

3. 打开仓库 **Settings → Pages**：
   - Source 选 **Deploy from a branch**
   - Branch 选 `main`，目录选 `/ (root)`，Save
4. 等 1–2 分钟，访问：

```
https://<你的用户名>.github.io/english-listening-pwa/
```

5. iPhone 用 **Safari** 打开上面的网址 → 点底部「分享」→ **添加到主屏幕**，即可像 App 一样全屏使用；打开过一次后，已播放过的音频和页面都会缓存，断网也能听。

## 功能说明

- **首页**：按 阶段 → 部分 两级选择
- **练习页两种模式**：
  - 盲听：只放音频，点卡片才显示英文和中文
  - 跟读：显示文字 + 播放按钮，可开「单句循环」
- **全局设置**（齿轮）：美音/英音、播放速度 0.5–1.25x、单句重复次数、句间停顿、主题
- **连播**：选中一个部分后自动顺序播放全部（配合重复次数 + 停顿）
- **没听懂**：每条可标记，存 localStorage；首页「只练没听懂的」可只看标记内容
- **PWA**：manifest + Service Worker，预缓存页面外壳，播放过的音频按需缓存
