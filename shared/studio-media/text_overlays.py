"""Create timed, styled ASS dialogue from a validated edit and the card's saved design."""
import math
from pathlib import Path
import re
import shutil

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
ANIMATIONS = ("none", "fade", "slide", "pop")


def verified_design(value):
    if not isinstance(value, dict) or set(value) != set(ROLES):
        raise ValueError("Missing title, heading or body design")
    for row in value.values():
        if (not isinstance(row, dict) or set(row) != {"font", "animation"}
                or row["font"] not in ASSETS or row["animation"] not in ANIMATIONS):
            raise ValueError("Unsupported typeface or appearance")
    return value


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


def overlay_filter(edit, tmp, width, height, duration):
    design = verified_design(edit["design"])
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
    for cue in cues:
        if not isinstance(cue, dict) or cue.get("role") not in ROLES:
            raise ValueError("Invalid caption role")
        role, text, start, end = (cue.get(key) for key in ("role", "text", "start", "end"))
        if (not isinstance(text, str) or not 1 <= len(text.strip()) <= 200 or text.count("\n") > 4
                or any(ord(ch) < 32 and ch not in "\n\r" for ch in text)
                or any(type(t) not in (int, float) or not math.isfinite(t) for t in (start, end))
                or not 0 <= start < end <= duration + .002 or round(start*100) >= round(end*100)):
            raise ValueError("Invalid caption text or interval")
        checked.append((role, text.strip(), start, end))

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
    sizes = {"title": .068, "heading": .053, "body": .043}
    lines = ["[Script Info]", "ScriptType: v4.00+", f"PlayResX: {width}", f"PlayResY: {height}",
             "WrapStyle: 0", "ScaledBorderAndShadow: yes", "", "[V4+ Styles]",
             "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding"]
    for role in ROLES:
        family = FAMILIES[design[role]["font"]]
        if design[role]["font"] in fonts:
            lines.append(f"Style: {role},{family},{round(width*sizes[role])},&H00FFFFFF,&H00FFFFFF,&H00141414,&H80000000,0,0,0,0,100,100,0,0,1,{max(1, round(width*.002))},1,8,{margins['left']},{margins['right']},0,1")
    lines += ["", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text"]
    for role, text, start, end in checked:
        y = y_positions[role]
        animation = design[role]["animation"]
        milliseconds = max(1, min(300, round((end - start)*500)))
        position = rf"\pos({x},{y})"
        if animation == "fade":
            position += rf"\fad({milliseconds},0)"
        elif animation == "slide":
            position = rf"\move({x},{y+round(height*.035)},{x},{y},0,{milliseconds})"
        elif animation == "pop":
            position += rf"\fscx75\fscy75\t(0,{milliseconds},\fscx100\fscy100)"
        text = cue_text(text, FAMILIES["armenian"], FAMILIES[design[role]["font"]])
        lines.append(f"Dialogue: 0,{clock(start)},{clock(end)},{role},,0,0,0,,{{{position}}}{text}")
    (tmp / "reel-text.ass").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return "ass=filename=reel-text.ass:fontsdir=reel-fonts"
