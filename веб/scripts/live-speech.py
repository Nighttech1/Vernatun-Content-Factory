"""One short Russian dictation session, raw mono 16 kHz PCM in memory only."""
import base64
import ctypes as c
import json
from pathlib import Path
import sys


def main():
    root = Path(__file__).resolve().parent / "speech-ru"
    lib = c.CDLL(str(root / "libvosk.so"))
    ptr, string = c.c_void_p, c.c_char_p

    def bind(name, result, *args):
        fn = getattr(lib, "vosk_" + name)
        fn.restype, fn.argtypes = result, args
        return fn

    bind("set_log_level", None, c.c_int)(-1)
    model = bind("model_new", ptr, string)(bytes(root / "model"))
    if not model:
        raise RuntimeError("Russian speech model unavailable")
    rec = bind("recognizer_new", ptr, ptr, c.c_float)(model, 16000)
    if not rec:
        raise RuntimeError("Cannot start recognizer")
    feed = bind("recognizer_accept_waveform", c.c_int, ptr, string, c.c_int)
    result = bind("recognizer_result", string, ptr)
    partial = bind("recognizer_partial_result", string, ptr)
    finish = bind("recognizer_final_result", string, ptr)
    phrases = []
    try:
        for line in sys.stdin:
            packet = json.loads(line)
            pcm = base64.b64decode(packet["audio"], validate=True)
            status = feed(rec, pcm, len(pcm))
            if status < 0:
                raise RuntimeError("Audio rejected")
            if status:
                phrases.append(json.loads(result(rec))["text"])
            if packet["final"]:
                hypothesis = json.loads(finish(rec))["text"]
            else:
                hypothesis = json.loads(partial(rec)).get("partial", "")
            text = " ".join(filter(None, [*phrases, hypothesis])).strip()
            print(json.dumps({"text": text}, ensure_ascii=False), flush=True)
            if packet["final"]:
                break
    finally:
        bind("recognizer_free", None, ptr)(rec)
        bind("model_free", None, ptr)(model)


if __name__ == "__main__":
    main()
