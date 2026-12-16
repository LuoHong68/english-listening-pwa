# -*- coding: utf-8 -*-
"""
英语听力 PWA —— 第一步：资料解析 + 音频生成

功能
  1. 读取 duolingo stage2 / stage3 的 md 资料（以及第一阶段的结构化数据）
  2. 解析成 data.json: [{id, stage, section, type, text, translation}]
  3. 用 edge-tts 生成两种口音音频:
       美音 us -> audio/us/{id}.mp3   (en-US-JennyNeural)
       英音 gb -> audio/gb/{id}.mp3   (en-GB-SoniaNeural)
  4. 断点续传（已存在的文件跳过）+ 并发控制 + 重试

用法
  python generate_audio.py                        # 全部阶段、全部部分
  python generate_audio.py --stages 3 --parts 1   # 只跑第三阶段第 1 部分（验证用）
  python generate_audio.py --no-audio             # 只生成 data.json，不合成音频
  python generate_audio.py --voice us             # 只生成美音
"""
import argparse
import asyncio
import glob
import json
import os
import re
import sys
import time

import edge_tts

BASE = os.path.dirname(os.path.abspath(__file__))

# ---- 资料位置（可按需要修改） ----
HEARING_ROOT = r"C:\Users\luohong\OneDrive\Desktop\多邻国听力练习"
STAGE3_MD = r"C:\Users\luohong\OneDrive\Desktop\duolingo stage3"
STAGE2_MD = r"C:\Users\luohong\OneDrive\Desktop\duolingo stage2"
STAGE1_STORY = os.path.join(HEARING_ROOT, "P1v3_第一阶段", "index.html")
ZH_DIRS = [
    os.path.join(HEARING_ROOT, "P2v3_第二阶段"),
    os.path.join(HEARING_ROOT, "P3v3_第三阶段"),
]

VOICES = {"us": "en-US-JennyNeural", "gb": "en-GB-SoniaNeural"}
RETRIES = 3
DEFAULT_CONC = 8

CN = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10}


def cn_num(s):
    if s == "十":
        return 10
    if len(s) == 1:
        return CN[s]
    if s.startswith("十"):
        return 10 + CN[s[1]]
    if s.endswith("十"):
        return CN[s[0]] * 10
    return CN[s[0]] * 10 + CN[s[2]]


VERB_MARK = (" is ", " am ", " are ", " was ", " were ", " have ", " has ", " like ",
             " love ", " want ", " need ", " speak ", " study ", " understand ", " do ",
             " does ", " can ", " i'm ", " i'd ", " let's ", " go ", " here is ", " where is ")


def classify(t):
    s = t.strip()
    if " " not in s and s[-1:] not in ".!?":
        return "word"
    if " " not in s:
        return "sentence"
    low = " " + s.lower() + " "
    if s[-1:] in ".!?" or any(m in low for m in VERB_MARK):
        return "sentence"
    return "phrase"


# 规则漏掉的故事标题（含小写虚词）
MISSED_TITLES = {"Drawing in the Park", "I Want a Pizza", "Look at My Painting"}

# 第二阶段的故事标题表（与旧解析保持一致，避免误删对白/漏删标题）
TITLES_S2 = {
    1: ['The Basketball Player', 'A Date'],
    3: ['Two Tickets Please!'],
    4: ['Thanks?'],
    5: ['The Dance Class', 'The Red Jacket'],
    6: ["You're Not Mary", 'The Passport'],
    7: ["Lucy's Famous Recipe"],
    8: ["Junior's Exercise", 'Doctor Eddy'],
    9: ['The Garden'],
    11: ['The Perfect Person'],
    12: ['Need Help?', 'The Basketball Player'],
    13: ["Junior's Choice", 'Two Tickets Please!'],
    14: ['I Really Want a Dog', 'Thanks?'],
    15: ['The Model', 'The Dance Class'],
    16: ['Bad Painting', "You're Not Mary"],
    17: ['Take My Photo', "Lucy's Famous Recipe"],
    18: ['A New Sport', "Junior's Exercise"],
    19: ['Lucy and the Dinosaurs', 'The Garden'],
    20: [],
    21: ['Where Are My Keys?', 'The Perfect Person'],
    22: ['Dirty Apartment'],
    23: ['The Monkeys', "Junior's Choice"],
    24: ['Good Art', 'I Really Want a Dog'],
    25: ['The Model'],
    26: ['I Feel Sick', 'Bad Painting'],
    27: ['I Want a Pizza', 'Take My Photo'],
    28: ['The Diary', 'A New Sport', "Oscar's Flowers"],
    29: ['Always Late', 'Lucy and the Dinosaurs', 'Day Off'],
    30: [],
}


def is_title(x):
    if x in MISSED_TITLES:
        return True
    if re.search(r"[.!…—]$", x):
        return False
    w = x.split()
    if not (2 <= len(w) <= 5):
        return False
    return all(t[0].isupper() for t in w if t[:1].isalpha())


def load_zh():
    zh = {}
    for d in ZH_DIRS:
        for p in sorted(glob.glob(os.path.join(d, "_zh_s*.json"))):
            try:
                zh.update(json.load(open(p, encoding="utf-8")))
            except Exception as e:
                print("跳过翻译文件", p, e)
    return zh


def parse_md_stage(src_dir, stage_label, id_prefix, parts_wanted, zh):
    """解析 stage2 / stage3 的 md 目录"""
    files = []
    for f in os.listdir(src_dir):
        if not f.endswith(".md"):
            continue
        raw = open(os.path.join(src_dir, f), encoding="utf-8-sig").read().splitlines()
        body = [x.strip() for x in raw if x.strip()]
        if not body:
            continue
        m = re.match(r"第[一二三]阶段第([一二三四五六七八九十]+)部分\s*(.*)", body[0])
        if not m:
            print("跳过（无标题）:", f)
            continue
        n = cn_num(m.group(1))
        if parts_wanted and n not in parts_wanted:
            continue
        files.append((n, m.group(2).strip(), body[1:]))
    files.sort()

    items = []
    for n, title, lines in files:
        seen = set()
        idx = 0
        s2_titles = TITLES_S2.get(n, []) if id_prefix == "s2" else None
        used_titles = set()
        for x in lines:
            if s2_titles is not None:
                if x in s2_titles and x not in used_titles:
                    used_titles.add(x)
                    continue
            elif is_title(x):
                continue
            key = x.lower()
            if key in seen:
                continue
            seen.add(key)
            idx += 1
            iid = "%s_%02d_%03d" % (id_prefix, n, idx)
            items.append({
                "id": iid,
                "stage": stage_label,
                "section": "第%d部分 %s" % (n, title),
                "type": classify(x),
                "text": x,
                "translation": zh.get(iid, ""),
            })
    return items


def parse_stage1(story_path):
    """第一阶段：从 P1v3 页面里读取 STORY 数据"""
    if not os.path.exists(story_path):
        return []
    html = open(story_path, encoding="utf-8").read()
    i = html.find("const STORY = ")
    if i < 0:
        return []
    j = html.find("</script>", i)
    frag = html[i + len("const STORY = "):j].rstrip()
    if frag.endswith(";"):
        frag = frag[:-1]
    story = json.loads(frag)
    items = []
    for c in story.get("chapters", []):
        if not c.get("ready", True):
            continue
        for it in c.get("items", []):
            items.append({
                "id": it["id"],
                "stage": "第一阶段",
                "section": "第%d章 %s" % (c["n"], c["title"]),
                "type": it.get("type", "sentence"),
                "text": it["text"],
                "translation": it.get("zh", ""),
            })
    return items


def build_items(stages, parts):
    zh = load_zh()
    items = []
    if "1" in stages:
        items += parse_stage1(STAGE1_STORY)
    if "2" in stages:
        items += parse_md_stage(STAGE2_MD, "第二阶段", "s2", parts, zh)
    if "3" in stages:
        items += parse_md_stage(STAGE3_MD, "第三阶段", "s3", parts, zh)
    return items


# ---------------- 音频生成 ----------------

async def one(sem, text, voice, path, fails):
    if os.path.exists(path) and os.path.getsize(path) > 800:
        return "skip"
    tmp = path + ".part"
    async with sem:
        for attempt in range(1, RETRIES + 1):
            try:
                await edge_tts.Communicate(text, voice).save(tmp)
                if os.path.getsize(tmp) > 800:
                    os.replace(tmp, path)
                    return "ok"
                raise RuntimeError("too small")
            except Exception as e:
                if os.path.exists(tmp):
                    try:
                        os.remove(tmp)
                    except OSError:
                        pass
                if attempt == RETRIES:
                    fails.append("%s\t%s\t%s" % (path, text, repr(e)))
                    return "fail"
                await asyncio.sleep(1.5 * attempt)
    return "fail"


async def gen_audio(items, audio_dir, voices, conc):
    jobs = []
    for it in items:
        for v in voices:
            p = os.path.join(audio_dir, v, it["id"] + ".mp3")
            os.makedirs(os.path.dirname(p), exist_ok=True)
            jobs.append((it["text"], VOICES[v], p))
    print("音频任务 %d 个（%d 条 × %d 种口音），并发 %d" % (len(jobs), len(items), len(voices), conc))
    t0 = time.time()
    sem = asyncio.Semaphore(conc)
    fails = []
    done = [0]

    async def wrap(t, voice, p):
        r = await one(sem, t, voice, p, fails)
        done[0] += 1
        if done[0] % 100 == 0:
            print("  %d/%d  %.0fs" % (done[0], len(jobs), time.time() - t0), flush=True)
        return r

    res = await asyncio.gather(*(wrap(t, v, p) for t, v, p in jobs))
    print("音频完成: 新生成 %d, 跳过 %d, 失败 %d, 用时 %.0fs"
          % (res.count("ok"), res.count("skip"), res.count("fail"), time.time() - t0))
    if fails:
        fp = os.path.join(audio_dir, "_fail.txt")
        open(fp, "w", encoding="utf-8").write("\n".join(fails))
        print("失败清单:", fp)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--stages", default="1,2,3", help="要处理的阶段，如 3 或 2,3")
    ap.add_argument("--parts", default="", help="只处理指定部分（stage2/3），如 1 或 1,2")
    ap.add_argument("--out", default=os.path.join(BASE, "data.json"))
    ap.add_argument("--audio", default=os.path.join(BASE, "audio"))
    ap.add_argument("--voice", default="both", choices=["both", "us", "gb"])
    ap.add_argument("--kind", default="all", choices=["all", "sentence", "vocab"],
                    help="筛选条目：all=全部, sentence=只要句子, vocab=只要单词和短语")
    ap.add_argument("--conc", type=int, default=DEFAULT_CONC)
    ap.add_argument("--no-audio", action="store_true")
    ap.add_argument("--skip-data", action="store_true", help="不写 data.json（并行配音时用）")
    a = ap.parse_args()

    stages = {x.strip() for x in a.stages.split(",") if x.strip()}
    parts = {int(x) for x in a.parts.split(",") if x.strip()} if a.parts else None

    items = build_items(stages, parts)
    if a.kind == "sentence":
        items = [it for it in items if it["type"] == "sentence"]
    elif a.kind == "vocab":
        items = [it for it in items if it["type"] in ("word", "phrase")]
    if not items:
        print("没有解析到条目，检查资料路径。")
        sys.exit(1)

    # 统计
    sections = []
    seen = set()
    for it in items:
        k = (it["stage"], it["section"])
        if k not in seen:
            seen.add(k)
            sections.append(k)
    have_zh = sum(1 for it in items if it["translation"])
    print("解析条目 %d 条，%d 个部分，其中带中文翻译 %d 条" % (len(items), len(sections), have_zh))
    for st in dict.fromkeys(s[0] for s in sections):
        n = sum(1 for it in items if it["stage"] == st)
        ns = sum(1 for s in sections if s[0] == st)
        print("  %s: %d 部分, %d 条" % (st, ns, n))

    if not a.skip_data:
        json.dump(items, open(a.out, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
        print("写入:", a.out)

    if not a.no_audio:
        voices = ["us", "gb"] if a.voice == "both" else [a.voice]
        asyncio.run(gen_audio(items, a.audio, voices, a.conc))


if __name__ == "__main__":
    main()
