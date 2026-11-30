"""Download licensed fonts for private host installation, with owner-supplied byte hashes."""
import hashlib
import io
from pathlib import Path
import sys
from urllib.request import Request, urlopen
from zipfile import ZipFile

SOURCES = (
    ("https://madfonts.com/download/4425/11/183539/aa-logotyper-font-family",
     "AA Logotyper.otf", "AA-Logotyper-Regular.otf", "d014da723a114374672763a25eb4a844031911839278af4146e70c6e53ca2aea", "Logotyper License.txt"),
    ("https://fontesk.com/download/127841/?tmstv=1702269391",
     "the_weekend.otf", "MV-WEEKEND.otf", "3eff48d31c0b0d52d9131a638f5fa35594d72c6132615bf9ce2f76ffa350a92f", "license.txt"),
)
target = Path(sys.argv[1])
target.mkdir(mode=0o700)
for url, member, name, expected, license_name in SOURCES:
    request = Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urlopen(request, timeout=30) as download:
        if not download.geturl().startswith("https://"):
            raise ValueError("Insecure font redirect")
        raw = download.read(8 * 1024 * 1024 + 1)
    if len(raw) > 8 * 1024 * 1024:
        raise ValueError("Font archive exceeds limit")
    with ZipFile(io.BytesIO(raw)) as archive:
        info = next(i for i in archive.infolist() if Path(i.filename).name == member)
        if info.file_size > 1024 * 1024:
            raise ValueError("Font exceeds limit")
        content = archive.read(info)
        if hashlib.sha256(content).hexdigest() != expected:
            raise ValueError("Font differs from the owner's approved file")
        (target / name).write_bytes(content)
        term = next((i for i in archive.infolist() if Path(i.filename).name.lower() == license_name.lower()), None)
        if term and term.file_size < 32000:
            (target / (name+".license.txt")).write_bytes(archive.read(term))
print("Verified AA Logotyper and MV Weekend against the owner's originals")
