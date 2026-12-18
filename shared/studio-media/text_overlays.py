"""Create timed, styled ASS dialogue from a validated edit and the card's saved design."""
import math
from pathlib import Path
import re
import shutil
import unicodedata

from vendor.ffmpeg_skill.platforms import safe_margins_px

ROOT = Path(__file__).resolve().parents[2]
INSTALLED = Path("/opt/vernatun-media/fonts")
ASSETS = {
    "mv-weekend": INSTALLED / "MV-WEEKEND.otf",
    "aa-logotyper": INSTALLED / "AA-Logotyper-Regular.otf",
    "glanz": ROOT / "shared/brand/fonts/Glanz.otf",
    "noto-serif": ROOT / "shared/brand/fonts/NotoSerifDisplay[wdth,wght].ttf",
}
# Family names embedded in the approved font files (including the host-pinned private faces).
FAMILIES = {"mv-weekend": "MV-WEEKEND", "aa-logotyper": "AA Logotyper", "glanz": "Glanz",
            "noto-serif": "Noto Serif Display", "armenian": "Noto Sans Armenian"}
ARMENIAN = ROOT / "веб/public/fonts/noto-sans-armenian.woff2"
ROLES = ("title", "heading", "body")
ANIMATIONS = ("none", "fade", "slide", "pop", "slide-down", "slide-left", "slide-right",
              "zoom-out", "bounce", "pulse", "rotate-left", "rotate-right", "stretch", "blur", "typewriter")
SIZES = {"title": 73, "heading": 57, "body": 46}


def verified_design(value):
    if not isinstance(value, dict) or not set(ROLES) <= set(value) <= {*ROLES, "hook"}:
        raise ValueError("Missing title, heading or body design")
    styles = {}
    for role in ROLES:
        row = value[role]
        if (not isinstance(row, dict) or set(row) - {"font", "animation", "size", "color"}
                or row.get("font") not in ASSETS or row.get("animation") not in ANIMATIONS):
            raise ValueError("Unsupported typeface or appearance")
        size = row.get("size", SIZES[role])
        color = row.get("color", "#FFFFFF")
        if type(size) is not int or not 12 <= size <= 240 or not isinstance(color, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
            raise ValueError("Invalid caption size or color")
        styles[role] = {**row, "size": size, "color": color}
    hook = value.get("hook", {})
    if not isinstance(hook, dict) or set(hook) - {"intro", "duration", "animation"}:
        raise ValueError("Invalid hook design")
    hook = {"intro": True, "duration": .3, "animation": "inherit", **hook}
    if (type(hook["intro"]) is not bool or hook["animation"] not in ("inherit", *ANIMATIONS)
            or type(hook["duration"]) not in (int, float) or not .1 <= hook["duration"] <= 3):
        raise ValueError("Invalid opening animation or duration")
    return {**styles, "hook": hook}


def entrance(animation, x, y, width, height, ms):
    pos = rf"\pos({x},{y})"
    dx, dy = round(width * .12), round(height * .035)
    offsets = {"slide": (0, dy), "slide-down": (0, -dy), "slide-left": (dx, 0), "slide-right": (-dx, 0)}
    if animation in offsets:
        left, top = offsets[animation]
        return rf"\move({x+left},{y+top},{x},{y},0,{ms})"
    if animation == "fade":
        return pos + rf"\fad({ms},0)"
    transforms = {
        "pop": (r"\fscx75\fscy75", r"\fscx100\fscy100"),
        "zoom-out": (r"\fscx145\fscy145", r"\fscx100\fscy100"),
        "rotate-left": (r"\frz-22", r"\frz0"),
        "rotate-right": (r"\frz22", r"\frz0"),
        "stretch": (r"\fscx55\fscy115", r"\fscx100\fscy100"),
    }
    if animation in transforms:
        first, last = transforms[animation]
        return pos + first + rf"\t(0,{ms},{last})"
    if animation == "pulse":
        peak = max(1, round(ms * .45))
        return pos + rf"\t(0,{peak},\fscx127\fscy127)\t({peak},{ms},\fscx100\fscy100)"
    return pos


def entrance_segments(animation, x, y, width, height, start, end, seconds):
    ms = max(1, round(min(seconds, end-start)*1000))
    if animation == "blur":
        # With a border, libass blurs just that border. Blur the actual fill until the entrance completes.
        clear = min(start + ms/1000, end)
        yield start, clear, (rf"\pos({x},{y})\bord0\shad0\blur{max(2, round(width*.014))}"
                             + rf"\t(0,{ms},\blur0)")
        if clock(clear) != clock(end):
            yield clear, end, rf"\pos({x},{y})"
    elif animation == "bounce":
        # ASS move has no easing. Adjacent dialogues follow the same glyphs through the overshoot.
        duration = ms/1000
        ticks = [(start, y+round(height*.05)), (start+duration*.47, y-round(height*.017)),
                 (start+duration*.74, y+round(height*.008)), (start+duration, y)]
        for (t0, y0), (t1, y1) in zip(ticks, ticks[1:]):
            if clock(t1) != clock(t0):
                yield t0, t1, rf"\move({x},{y0},{x},{y1},0,{max(1,round((t1-t0)*1000))})"
        if clock(ticks[-1][0]) != clock(end):
            yield ticks[-1][0], end, rf"\pos({x},{y})"
    else:
        yield start, end, entrance(animation, x, y, width, height, ms)


def clock(seconds):
    ticks = round(seconds * 100)
    return f"{ticks // 360000}:{ticks // 6000 % 60:02d}:{ticks // 100 % 60:02d}.{ticks % 100:02d}"


def escaped(text):
    # Neutralize override escapes from dialogue. Only tags we emit may change the render.
    return text.replace("\\", "\\\u2060").replace("{", r"\{").replace("}", r"\}").replace("\n", r"\N")


def cue_text(text, armenian, primary):
    runs = re.split(r"([\u0531-\u058f\ufb13-\ufb17]+)", text.replace("\r", ""))
    return "".join(r"{\fn" + armenian + "}" + escaped(run) + r"{\fn" + primary + "}" if index % 2 else escaped(run)
                   for index, run in enumerate(runs))


def typed_text(text, primary, seconds):
    # Libass lays out the whole cue from the start. Its karaoke tags reveal each
    # syllable instantly, so centred and wrapped captions stay in place.
    groups = []
    for char in text.replace("\r", ""):
        attached = (unicodedata.category(char).startswith("M") or char == "\u200d"
                    or 0x1F3FB <= ord(char) <= 0x1F3FF)
        if groups and (attached or groups[-1].endswith("\u200d")):
            groups[-1] += char
        else:
            groups.append(char)
    out = []
    ticks = round(seconds * 100)
    for i, group in enumerate(groups):
        step = round((i + 1) * ticks / len(groups)) - round(i * ticks / len(groups))
        out.append(r"{\2a&HFF&\4a&HFF&\ko" + str(step) + "}" + cue_text(group, FAMILIES["armenian"], primary))
    return "".join(out)


def woman_icon(lines,start,end,width,height,size,colon=False):
    # The private title font has no emoji. Draw a compact, font-independent
    # bust as the speaker marker on the line above the dialogue.
    x,y=width//2,round(height/2-size*2.22)
    if colon:
        x-=round(size*.12)
        tags=rf"\an5\pos({x+round(size*.65)},{y})\bord{max(1,round(size*.043))}"
        lines.append(f"Dialogue: 1,{clock(start)},{clock(end)},title,,0,0,0,,{{{tags}}}:")
    k=size/80
    for layer,(color,path) in enumerate((
        ("201719","m 2 68 l 3 28 b 4 -8 76 -8 77 28 l 78 68 b 62 79 18 79 2 68"),
        ("784DD5","m 8 79 b 12 56 68 56 72 79"),
        ("FFD055","m 14 30 b 25 31 42 24 48 14 b 52 24 59 27 66 29 l 66 41 b 63 74 17 74 14 41"),
        ("332120","m 25 36 b 25 30 32 30 32 36 b 32 42 25 42 25 36 m 48 36 b 48 30 55 30 55 36 b 55 42 48 42 48 36"),
        ("863C26","m 30 48 b 38 52 42 52 50 48 b 46 59 34 59 30 48"),
    ),1):
        path=re.sub(r'-?\d+',lambda m:str(round(int(m[0])*k)),path)
        bgr=color[4:]+color[2:4]+color[:2]
        tags=rf"\an7\pos({x-round(40*k)},{y-round(40*k)})\p1\bord0\shad0\1c&H{bgr}&"
        lines.append(f"Dialogue: {layer},{clock(start)},{clock(end)},title,,0,0,0,,{{{tags}}}{path}")


def overlay_filter(edit, tmp, width, height, duration):
    design = edit["design"]
    captions = edit.get("captions", [])
    if not isinstance(captions, list) or len(captions) > 150:
        raise ValueError("Invalid caption list")
    cues = captions
    hook = edit.get("hook")
    if hook is not None:
        if not isinstance(hook, dict):
            raise ValueError("Invalid opening title")
        cues = [{**hook, "role": "title"}, *captions]
    if not cues:
        return None
    checked = []
    for index, cue in enumerate(cues):
        if not isinstance(cue, dict) or cue.get("role") not in ROLES:
            raise ValueError("Invalid caption role")
        role, text, start, end = (cue.get(key) for key in ("role", "text", "start", "end"))
        if (not isinstance(text, str) or not 1 <= len(text.strip()) <= 200 or text.count("\n") > 4
                or any(ord(ch) < 32 and ch not in "\n\r" for ch in text)
                or any(type(t) not in (int, float) or not math.isfinite(t) for t in (start, end))
                or not 0 <= start < end <= duration + .002 or round(start*100) >= round(end*100)):
            raise ValueError("Invalid caption text or interval")
        checked.append((role, text.strip(), start, end, hook is not None and index == 0))

    font_dir = tmp / "reel-fonts"
    font_dir.mkdir()
    fonts = {design[role]["font"] for role, *_ in checked}
    paths = {font: ASSETS[font] for font in fonts}
    paths["armenian"] = ARMENIAN
    for font, path in paths.items():
        shutil.copyfile(path, font_dir / (font + path.suffix))
    margins = safe_margins_px("reels", width, height)
    x = round((width + margins["left"] - margins["right"]) / 2)
    y_positions = {"title": max(margins["top"], round(height*.16)), "heading": round(height*.38),
                   "body": min(round(height*.63), height - margins["bottom"])}
    lines = ["[Script Info]", "ScriptType: v4.00+", f"PlayResX: {width}", f"PlayResY: {height}",
             "WrapStyle: 0", "ScaledBorderAndShadow: yes", "", "[V4+ Styles]",
             "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding"]
    for role in ROLES:
        family = FAMILIES[design[role]["font"]]
        if design[role]["font"] in fonts:
            size = max(1, round(width * design[role]["size"] / 1080))
            rgb = design[role]["color"][1:]
            color = "&H00" + rgb[4:6] + rgb[2:4] + rgb[:2]
            lines.append(f"Style: {role},{family},{size},{color},{color},&H00141414,&H80000000,0,0,0,0,100,100,0,0,1,{max(1, round(width*.002))},1,8,{margins['left']},{margins['right']},0,1")
    lines += ["", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text"]
    for role, text, start, end, is_hook in checked:
        hook_style = design["hook"]
        animation = hook_style["animation"] if is_hook and hook_style["animation"] != "inherit" else design[role]["animation"]
        seconds = hook_style["duration"] if is_hook else min(.3, (end-start)/2)
        primary = FAMILIES[design[role]["font"]]
        if is_hook and hook.get("center") is True:
            size=round(width*design[role]["size"]/1080)
            icon=text.startswith("👩")
            if icon:
                text=text.removeprefix("👩").lstrip("️ ")
                woman_icon(lines,start,end,width,height,size,text.startswith(":"))
                text=text.removeprefix(":").strip()
            if not text:
                raise ValueError("Empty title")
            text=cue_text(text,FAMILIES["armenian"],primary)
            tags=rf"\an5\pos({width//2},{height//2+(round(size*.42) if icon else 0)})\bord{max(2,round(width*.004))}\shad{round(width*.002)}"
            lines.append(f"Dialogue: 0,{clock(start)},{clock(end)},{role},,0,0,0,,{{{tags}}}{text}")
            continue
        if animation == "typewriter":
            if not is_hook:
                seconds = min(len(text) * .075, (end - start) * .75)
            text = typed_text(text, primary, min(seconds, end - start))
        else:
            text = cue_text(text, FAMILIES["armenian"], primary)
        for t0, t1, tags in entrance_segments(animation, x, y_positions[role], width, height, start, end, seconds):
            lines.append(f"Dialogue: 0,{clock(t0)},{clock(t1)},{role},,0,0,0,,{{{tags}}}{text}")
    (tmp / "reel-text.ass").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return "ass=filename=reel-text.ass:fontsdir=reel-fonts"
