#!/usr/bin/env python3
"""Fetch one public reference through a job-specific, pinned HTTPS tunnel in an offline namespace."""
import argparse
import contextlib
from datetime import datetime, timezone
from html.parser import HTMLParser
from urllib.request import build_opener, HTTPRedirectHandler, ProxyHandler, Request
import ipaddress
import json
import os
from pathlib import Path
import re
import resource
import selectors
import shutil
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import parse_qs, urlsplit

MAX_FILE = 64 * 1024**2
HOSTS = {
    "rutube": ("rutube.ru",),
    "youtube": ("youtube.com", "youtu.be", "googlevideo.com", "ytimg.com", "youtube-nocookie.com"),
    "instagram": ("instagram.com", "cdninstagram.com", "fbcdn.net"),
    "tiktok": ("tiktok.com", "tiktokcdn.com", "tiktokcdn-us.com", "tiktokv.com", "byteoversea.com"),
}


def public_url(url):
    p = urlsplit(url)
    if p.scheme != "https" or p.username or p.password or p.port not in (None, 443) or len(url) > 1024:
        raise ValueError("Unsupported reference URL")
    host = p.hostname or ""
    if host == "rutube.ru" and re.fullmatch(r"/video/[a-f0-9]{32}/?",p.path):
        return "rutube","https://rutube.ru"+p.path.rstrip("/")+"/"
    if host in {"www.youtube.com", "youtube.com", "m.youtube.com", "youtu.be"}:
        video = (parse_qs(p.query).get("v", [""])[0] if p.path == "/watch" and host != "youtu.be" else
                 p.path[1:] if host == "youtu.be" else p.path.removeprefix("/shorts/") if p.path.startswith("/shorts/") else "")
        if re.fullmatch(r"[\w-]{11}", video, re.ASCII):
            return "youtube", "https://www.youtube.com/watch?v=" + video
    if host in {"www.instagram.com", "instagram.com"} and re.fullmatch(r"/(?:p|reel|reels)/[A-Za-z0-9_-]{3,64}/?", p.path):
        return "instagram", "https://www.instagram.com" + p.path
    if host in {"www.tiktok.com", "tiktok.com"} and re.fullmatch(r"/@[A-Za-z0-9._-]{1,50}/video/\d{8,25}/?", p.path):
        return "tiktok", "https://www.tiktok.com" + p.path
    if host in {"vm.tiktok.com", "vt.tiktok.com"} and re.fullmatch(r"/[A-Za-z0-9]{4,20}/?", p.path):
        return "tiktok", "https://" + host + p.path
    raise ValueError("Expected a public Instagram Reel, TikTok video or YouTube video")


def destination(authority, provider):
    match = re.fullmatch(r"([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+):443", authority)
    if not match:
        raise ValueError("HTTPS host required")
    hostname = match[1].lower()
    allowed = ((hostname == "picmany.com" or CDN.fullmatch(hostname)) if provider == "public-card" else
               any(hostname == h or hostname.endswith("." + h) for h in HOSTS[provider]))
    if not allowed:
        raise ValueError("Origin not allowed for this provider")
    records = socket.getaddrinfo(hostname, 443, family=socket.AF_INET, type=socket.SOCK_STREAM)
    addresses = [ipaddress.IPv4Address(r[4][0]) for r in records]
    if not addresses or not all(a.is_global and not a.is_multicast and not a.is_reserved for a in addresses):
        raise ValueError("Nonpublic origin")
    return str(addresses[0]), 443


def relay(left, right, consume):
    with selectors.DefaultSelector() as selector:
        selector.register(left, selectors.EVENT_READ, right)
        selector.register(right, selectors.EVENT_READ, left)
        while (events := selector.select(timeout=15)):
            for key, _ in events:
                chunk = key.fileobj.recv(64 * 1024)
                if not chunk or not consume(len(chunk)):
                    return
                key.data.sendall(chunk)


class Outbound(socketserver.StreamRequestHandler):
    rbufsize = 0
    timeout = 10

    def handle(self):
        try:
            line = self.rfile.readline(2048).decode("ascii").split()
            if len(line) != 3 or line[0] != "CONNECT" or line[2] not in {"HTTP/1.0", "HTTP/1.1"}:
                raise ValueError("HTTPS CONNECT required")
            size = 0
            while size < 8192:
                header = self.rfile.readline(2048)
                if header == b"\r\n":
                    break
                if not header:
                    return
                size += len(header)
            else:
                raise ValueError("Header limit")
            addr = destination(line[1], self.server.provider)
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as origin:
                origin.settimeout(10)
                origin.connect(addr)  # Connect to the exact public address validated above.
                self.wfile.write(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                relay(self.connection, origin, self.server.consume)
        except (OSError, UnicodeError, ValueError):
            with contextlib.suppress(OSError):
                self.wfile.write(b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n")


class UnixGateway(socketserver.ThreadingUnixStreamServer):
    daemon_threads = True

    def __init__(self, path, provider):
        self.provider = provider
        self.budget = MAX_FILE + 24 * 1024**2
        self.deadline = time.monotonic() + 125
        self.lock = threading.Lock()
        super().__init__(str(path), Outbound)

    def consume(self, size):
        with self.lock:
            self.budget -= size
            return self.budget >= 0 and time.monotonic() < self.deadline


class Loopback(socketserver.BaseRequestHandler):
    def handle(self):
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as uplink:
            uplink.settimeout(10)
            uplink.connect("/gateway/socket")
            relay(self.request, uplink, lambda _: True)


CDN = re.compile(r"(?:scontent|video)(?:[-.][a-z0-9-]+)*\.(?:cdninstagram\.com|fbcdn\.net)")
REEL_PATH = re.compile(r"/(?:reel|reels)/([a-zA-Z0-9_-]{3,64})/?")


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


class PublicVideoCard(HTMLParser):
    def __init__(self, code):
        super().__init__()
        self.page = "https://picmany.com/reel/" + code
        self.structured = False
        self.videos = set()

    def handle_starttag(self, tag, attrs):
        if tag == "script":
            self.structured = dict(attrs).get("type") == "application/ld+json"

    def handle_endtag(self, tag):
        if tag == "script":
            self.structured = False

    def handle_data(self, value):
        if not self.structured:
            return
        try:
            doc = json.loads(value)
            if not isinstance(doc, dict) or doc.get("@type") != "VideoObject" or doc.get("url") != self.page:
                return
            if doc.get("requiresSubscription") in (True, "true", "True") or doc.get("isAccessibleForFree") in (False, "false", "False"):
                return
            url = doc.get("contentUrl")
            if not isinstance(url,str) or not url.isascii() or len(url) > 8192 or re.search(r"[\x00-\x20\x7f\\]", url):
                return
            parsed = urlsplit(url)
            if parsed.scheme == "https" and CDN.fullmatch(parsed.netloc) and not parsed.fragment and parsed.path.startswith("/"):
                self.videos.add(url)
        except (TypeError,ValueError):
            return


def read_public_video(opener, code, output, *, guard=lambda: None):
    """Resolve only exact VideoObject /reel/CODE and stream CDN response to a new temporary file."""
    parser = PublicVideoCard(code)
    deadline = time.monotonic() + 45
    request = Request(parser.page, headers={"Accept":"text/html","User-Agent":"Vernatun-Studio/1.0"})
    with opener.open(request, timeout=8) as html:
        if html.status != 200 or html.geturl() != parser.page or html.headers.get_content_type() != "text/html":
            raise ValueError("Public page unavailable")
        data = html.read(1024**2 + 1)
        if len(data) > 1024**2:
            raise ValueError("Public page too large")
        parser.feed(data.decode("utf-8"))
        parser.close()
    if len(parser.videos) != 1:
        raise ValueError("Public video unavailable")
    url, = parser.videos
    guard()
    with opener.open(Request(url,headers={"Accept":"video/mp4","User-Agent":"Vernatun-Studio/1.0"}), timeout=8) as media:
        if media.status != 200 or media.geturl() != url or media.headers.get_content_type() != "video/mp4":
            raise ValueError("Public video unavailable")
        length = media.headers.get("Content-Length")
        if length is not None and (not length.isdigit() or not 0 < int(length) <= MAX_FILE):
            raise ValueError("Public video too large")
        total = 0
        with output.open("xb") as dest:
            while time.monotonic() < deadline:
                guard()
                piece = media.read(min(65536, MAX_FILE + 1 - total))
                if not piece:
                    if total <= 0 or (length and total != int(length)):
                        raise ValueError("Incomplete public video")
                    return
                total += len(piece)
                if total > MAX_FILE:
                    raise ValueError("Public video too large")
                dest.write(piece)
        raise ValueError("Public video timeout")


def inside(url, metadata_only=False, public_card=False):
    # This branch executes only in the disconnected bubblewrap network namespace.
    class Forwarder(socketserver.ThreadingTCPServer):
        daemon_threads = True
    with Forwarder(("127.0.0.1", 0), Loopback) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        resource.setrlimit(resource.RLIMIT_FSIZE, (MAX_FILE, MAX_FILE))
        proxy = "http://127.0.0.1:" + str(server.server_address[1])
        if public_card:
            provider, canonical = public_url(url)
            match = REEL_PATH.fullmatch(urlsplit(canonical).path)
            if provider != "instagram" or not match or metadata_only:
                raise ValueError("Expected public Reel")
            read_public_video(build_opener(ProxyHandler({"https":proxy}), NoRedirect()), match[1], Path("/output/original"))
            return 0
        argv = ["/tool/yt-dlp", "--ignore-config", "--no-plugin-dirs", "--no-cache-dir",
                "--no-playlist", "--playlist-items", "1", "--socket-timeout", "8", "--retries", "1",
                "--fragment-retries", "1", "--max-filesize", str(MAX_FILE), "--no-part",
                "--proxy", "http://127.0.0.1:" + str(server.server_address[1]),
                "--write-info-json", "--output", "/output/original"]
        if metadata_only:
            argv += ["--skip-download", "--ignore-no-formats-error"]
        elif public_url(url)[0] == "rutube":
            argv += ["--format","best[ext=mp4][height<=720]", "--abort-on-unavailable-fragments"]
        else:
            argv += ["--format", "best[ext=mp4][height<=1080]/best[ext=mp4]/best[ext=webm]"]
        argv += ["--", url]
        return subprocess.run(argv, stdin=subprocess.DEVNULL, timeout=115, check=False).returncode


def observed_stats(item, url, observed_at):
    result = []
    for metric, field in {"views": "view_count", "likes": "like_count", "shares": "share_count",
                          "comments": "comment_count"}.items():
        value = item.get(field)
        if type(value) is int and 0 <= value <= 2**53 - 1:
            result.append({"metric": metric, "value": value, "source": url, "observedAt": observed_at})
    return result


def fetch(url, output, *, metadata_only=False, public_card=False):
    provider, url = public_url(url)
    if public_card and (provider != "instagram" or not REEL_PATH.fullmatch(urlsplit(url).path) or metadata_only):
        raise ValueError("Expected public Reel")
    bwrap = shutil.which("bwrap")
    ytdlp = shutil.which("yt-dlp") or "/opt/vernatun-media/bin/yt-dlp"
    if not bwrap or (not public_card and not os.access(ytdlp, os.X_OK)):
        raise ValueError("Reference downloader unavailable; upload the original file")
    if output.exists() or output.is_symlink():
        raise ValueError("Destination exists")
    with tempfile.TemporaryDirectory(prefix=".ref-", dir=output.parent) as scratch:
        stage = Path(scratch)
        gateway = stage / "gateway"
        gateway.mkdir()
        results = stage / "files"
        results.mkdir()
        argv = [bwrap, "--die-with-parent", "--new-session", "--unshare-all", "--clearenv",
                "--ro-bind", "/usr", "/usr", "--dev", "/dev", "--dir", "/proc", "--tmpfs", "/tmp"]
        for name in ("bin", "sbin", "lib", "lib64"):
            path = Path("/") / name
            if path.is_symlink():
                argv += ["--symlink", os.readlink(path), str(path)]
            elif path.is_dir():
                argv += ["--ro-bind", str(path), str(path)]
        for path in (Path("/etc/ssl/certs"), Path("/etc/ld.so.cache")):
            if path.exists():
                argv += ["--ro-bind", str(path), str(path)]
        argv += ["--dir", "/tool"]
        if not public_card:
            argv += ["--ro-bind", str(Path(ytdlp).resolve()), "/tool/yt-dlp"]
        argv += ["--ro-bind", str(Path(__file__).resolve()), "/tool/reference.py",
                 "--ro-bind", str(gateway), "/gateway", "--bind", str(results), "/output",
                 "--setenv", "PATH", "/usr/bin:/bin", "--setenv", "HOME", "/tmp", "--setenv", "LANG", "C.UTF-8",
                 "--chdir", "/output", "--", "/usr/bin/python3", "/tool/reference.py", "--inside", "--url", url]
        if metadata_only:
            argv.append("--metadata-only")
        if public_card:
            argv.append("--public-card")
        with UnixGateway(gateway / "socket", "public-card" if public_card else provider) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                subprocess.run(argv, timeout=125, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                               stderr=subprocess.PIPE, check=True)
            finally:
                server.shutdown()
        if metadata_only:
            metadata = results / "original.info.json"
            if metadata.is_symlink() or not metadata.is_file() or metadata.stat().st_size > 2 * 1024**2:
                raise ValueError("Public metadata unavailable")
            info = json.loads(metadata.read_text(encoding="utf-8"))
            return {key: info.get(key) for key in ("id", "webpage_url", "title", "description",
                    "uploader", "channel", "uploader_id", "view_count", "like_count", "comment_count",
                    "share_count", "save_count", "upload_date", "timestamp", "thumbnail")}
        file = results / "original"
        if file.is_symlink() or not file.is_file() or not 0 < file.stat().st_size <= MAX_FILE:
            raise ValueError("Public source unavailable; upload the original file")
        stats = []
        metadata = results / "original.info.json"
        if metadata.is_file() and not metadata.is_symlink() and metadata.stat().st_size <= 2 * 1024**2:
            with contextlib.suppress(OSError, ValueError, TypeError, AttributeError):
                stats = observed_stats(json.loads(metadata.read_text(encoding="utf-8")), url,
                                       datetime.now(timezone.utc).isoformat())
        os.link(file, output)
        return stats


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--url", required=True)
    cli.add_argument("--output", type=Path)
    cli.add_argument("--metadata-only", action="store_true")
    cli.add_argument("--public-card", action="store_true")
    cli.add_argument("--inside", action="store_true", help=argparse.SUPPRESS)
    args = cli.parse_args()
    if args.inside:
        sys.exit(inside(args.url, args.metadata_only, args.public_card))
    if not args.output:
        cli.error("--output is required")
    try:
        if args.metadata_only:
            print(json.dumps(fetch(args.url, args.output, metadata_only=True), ensure_ascii=False))
            sys.exit(0)
        stats = fetch(args.url, args.output, public_card=args.public_card)
        print(json.dumps({"status": "downloaded", "bytes": args.output.stat().st_size, "verifiedStats": stats}))
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        # Only a closed set of statuses may cross the media boundary. Never return logs or signed URLs.
        reason="public_reference_unavailable"
        detail=(str(exc)+str(getattr(exc,"stderr",b""))).lower()
        for token,label in (("downloader unavailable","no_tool"), ("bwrap:","isolated_process"),
                            ("timed out","time_limit"), ("forbidden","origin_denied"),
                            ("sign in","login_required"), ("too long","path_length"),
                            ("format is not available","format_unavailable"), ("max-filesize","size_limit")):
            if token in detail:
                reason=label
                break
        print(json.dumps({"status": "waiting_material", "reason": reason, "action": "upload_original"}))
        sys.exit(2)
